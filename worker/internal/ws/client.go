package ws

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/tozix/giga-vox/worker/internal/config"
	"github.com/tozix/giga-vox/worker/internal/resources"
)

const (
	maxWSMessageBytes = 64 * 1024 * 1024 // 64 MiB aligned with Master
	initialBackoff    = 1 * time.Second
	maxBackoff        = 30 * time.Second
	maxPendingResults = 64
	pendingResultTTL  = 10 * time.Minute
)

// OfferHandler is called asynchronously whenever Master sends a `task_offer`.
type OfferHandler func(offer TaskOfferPayload)

type pendingFrame struct {
	taskID    string
	event     string
	payload   any
	createdAt time.Time
}

// Client manages the persistent raw WebSocket connection to Master (/ws/node).
type Client struct {
	cfg          *config.Config
	capabilities WorkerCapabilities
	admission    *resources.AdmissionController
	onOffer      OfferHandler
	logger       *slog.Logger

	connMu  sync.RWMutex
	conn    *websocket.Conn
	writeMu sync.Mutex

	pendingMu sync.Mutex
	pending   map[string]pendingFrame
}

// NewClient constructs a WebSocket client for Master communication.
func NewClient(
	cfg *config.Config,
	capabilities WorkerCapabilities,
	admission *resources.AdmissionController,
	onOffer OfferHandler,
	logger *slog.Logger,
) *Client {
	if logger == nil {
		logger = slog.Default()
	}
	return &Client{
		cfg:          cfg,
		capabilities: capabilities,
		admission:    admission,
		onOffer:      onOffer,
		logger:       logger,
		pending:      make(map[string]pendingFrame),
	}
}

// Run maintains the WebSocket connection with exponential backoff until ctx is canceled.
func (c *Client) Run(ctx context.Context) error {
	wsURL, err := c.cfg.NormalizedWSURL()
	if err != nil {
		return fmt.Errorf("normalize MASTER_WS_URL: %w", err)
	}

	backoff := initialBackoff
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		connectedAt := time.Now()
		err := c.runSession(ctx, wsURL)
		if ctx.Err() != nil {
			return ctx.Err()
		}

		if time.Since(connectedAt) > 10*time.Second {
			backoff = initialBackoff
		}

		c.logger.Warn("WebSocket disconnected; scheduling reconnect",
			"error", err,
			"backoff_sec", backoff.Seconds(),
		)

		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(backoff):
		}

		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}
}

func (c *Client) runSession(ctx context.Context, wsURL string) error {
	headers := http.Header{}
	headers.Set("X-Node-Id", c.cfg.NodeID)
	if c.cfg.NodeToken != "" {
		headers.Set("Authorization", "Bearer "+c.cfg.NodeToken)
	}

	dialCtx, cancelDial := context.WithTimeout(ctx, 15*time.Second)
	conn, resp, err := websocket.Dial(dialCtx, wsURL, &websocket.DialOptions{
		HTTPHeader: headers,
	})
	cancelDial()
	if err != nil {
		if resp != nil {
			return fmt.Errorf("dial %s failed (HTTP %d): %w", wsURL, resp.StatusCode, err)
		}
		return fmt.Errorf("dial %s failed: %w", wsURL, err)
	}

	conn.SetReadLimit(maxWSMessageBytes)
	c.setConn(conn)
	defer func() {
		c.clearConn(conn)
		_ = conn.Close(websocket.StatusNormalClosure, "session ended")
	}()

	c.logger.Info("connected to Master WebSocket", "url", wsURL, "node_id", c.cfg.NodeID)

	if err := c.sendRegister(ctx); err != nil {
		return fmt.Errorf("send worker_register: %w", err)
	}

	// Re-send any terminal results buffered while disconnected.
	c.flushPending(ctx)

	sessionCtx, cancelSession := context.WithCancel(ctx)
	defer cancelSession()

	go c.heartbeatLoop(sessionCtx)

	for {
		msgType, data, err := conn.Read(sessionCtx)
		if err != nil {
			return err
		}
		if msgType != websocket.MessageText {
			continue
		}
		c.handleMessage(data)
	}
}

func (c *Client) handleMessage(raw []byte) {
	var env Envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		c.logger.Warn("received invalid JSON frame from Master", "error", err)
		return
	}

	switch env.Event {
	case "worker_ack":
		var ack WorkerAckPayload
		if err := json.Unmarshal(env.Data, &ack); err != nil {
			c.logger.Warn("failed to parse worker_ack", "error", err)
			return
		}
		c.logger.Info("Master acknowledged worker registration",
			"node_id", ack.NodeID,
			"accepted", ack.Accepted,
			"server_time", ack.ServerTime,
		)

	case "task_offer":
		var offer TaskOfferPayload
		if err := json.Unmarshal(env.Data, &offer); err != nil {
			c.logger.Warn("failed to parse task_offer", "error", err)
			return
		}
		if c.onOffer != nil {
			go c.onOffer(offer)
		}

	case "task_ack":
		var ack TaskAckPayload
		if err := json.Unmarshal(env.Data, &ack); err != nil {
			c.logger.Warn("failed to parse task_ack", "error", err)
			return
		}
		c.ackPending(ack.TaskID)
		c.logger.Debug("Master acknowledged task completion",
			"task_id", ack.TaskID,
			"ok", ack.OK,
			"skipped", ack.Skipped,
		)

	default:
		c.logger.Debug("ignoring unknown event from Master", "event", env.Event)
	}
}

func (c *Client) sendRegister(ctx context.Context) error {
	running := c.admission.RunningTaskIDs()
	if running == nil {
		running = []string{}
	}
	payload := WorkerRegisterPayload{
		NodeID:       c.cfg.NodeID,
		Version:      config.WorkerVersion,
		Capabilities: c.capabilities,
		Resources:    c.admission.Snapshot(),
		RunningTasks: running,
	}
	return c.Send(ctx, "worker_register", payload)
}

func (c *Client) heartbeatLoop(ctx context.Context) {
	ticker := time.NewTicker(c.cfg.HeartbeatInterval())
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			running := c.admission.RunningTaskIDs()
			if running == nil {
				running = []string{}
			}
			payload := HeartbeatPayload{
				Version:      config.WorkerVersion,
				Capabilities: c.capabilities,
				Resources:    c.admission.Snapshot(),
				RunningTasks: running,
			}
			sendCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := c.Send(sendCtx, "heartbeat", payload)
			cancel()
			if err != nil && ctx.Err() == nil {
				c.logger.Warn("failed to send heartbeat", "error", err)
			}
		}
	}
}

// Send writes a JSON envelope on the active WebSocket connection.
func (c *Client) Send(ctx context.Context, event string, data any) error {
	frame, err := MarshalEnvelope(event, data)
	if err != nil {
		return fmt.Errorf("marshal %s: %w", event, err)
	}

	c.connMu.RLock()
	conn := c.conn
	c.connMu.RUnlock()
	if conn == nil {
		return errors.New("websocket not connected")
	}

	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	return conn.Write(ctx, websocket.MessageText, frame)
}

// SendTaskAccept notifies Master that the worker accepted taskID.
func (c *Client) SendTaskAccept(ctx context.Context, taskID string) error {
	return c.Send(ctx, "task_accept", TaskAcceptPayload{TaskID: taskID})
}

// SendTaskReject notifies Master that the worker rejected taskID with a typed reason.
func (c *Client) SendTaskReject(ctx context.Context, taskID string, reason resources.RejectReason) error {
	return c.Send(ctx, "task_reject", TaskRejectPayload{
		TaskID: taskID,
		Reason: string(reason),
	})
}

// SendTaskProgress sends a best-effort stage progress update.
func (c *Client) SendTaskProgress(ctx context.Context, payload TaskProgressPayload) {
	sendCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := c.Send(sendCtx, "task_progress", payload); err != nil {
		c.logger.Debug("task_progress send skipped", "task_id", payload.TaskID, "stage", payload.Stage, "error", err)
	}
}

// SendTaskResult sends `task_result` and buffers it for automatic resend on reconnect if delivery fails.
func (c *Client) SendTaskResult(ctx context.Context, payload TaskResultPayload) error {
	return c.sendTerminal(ctx, payload.TaskID, "task_result", payload)
}

// SendTaskFailed sends `task_failed` and buffers it for automatic resend on reconnect if delivery fails.
func (c *Client) SendTaskFailed(ctx context.Context, payload TaskFailedPayload) error {
	return c.sendTerminal(ctx, payload.TaskID, "task_failed", payload)
}

func (c *Client) sendTerminal(ctx context.Context, taskID, event string, payload any) error {
	c.storePending(pendingFrame{
		taskID:    taskID,
		event:     event,
		payload:   payload,
		createdAt: time.Now(),
	})

	sendCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := c.Send(sendCtx, event, payload); err != nil {
		c.logger.Warn("failed to deliver terminal task event; buffered for reconnect resend",
			"task_id", taskID,
			"event", event,
			"error", err,
		)
		return err
	}
	return nil
}

// CloseGracefully closes the active WebSocket with normal closure code.
func (c *Client) CloseGracefully() {
	c.connMu.RLock()
	conn := c.conn
	c.connMu.RUnlock()
	if conn != nil {
		_ = conn.Close(websocket.StatusNormalClosure, "worker shutting down")
	}
}

func (c *Client) setConn(conn *websocket.Conn) {
	c.connMu.Lock()
	c.conn = conn
	c.connMu.Unlock()
}

func (c *Client) clearConn(conn *websocket.Conn) {
	c.connMu.Lock()
	if c.conn == conn {
		c.conn = nil
	}
	c.connMu.Unlock()
}

func (c *Client) storePending(frame pendingFrame) {
	c.pendingMu.Lock()
	defer c.pendingMu.Unlock()

	now := time.Now()
	for id, f := range c.pending {
		if now.Sub(f.createdAt) > pendingResultTTL {
			delete(c.pending, id)
		}
	}
	if len(c.pending) >= maxPendingResults {
		var oldestID string
		var oldestTime time.Time
		for id, f := range c.pending {
			if oldestID == "" || f.createdAt.Before(oldestTime) {
				oldestID = id
				oldestTime = f.createdAt
			}
		}
		if oldestID != "" {
			delete(c.pending, oldestID)
		}
	}
	c.pending[frame.taskID] = frame
}

func (c *Client) ackPending(taskID string) {
	c.pendingMu.Lock()
	delete(c.pending, taskID)
	c.pendingMu.Unlock()
}

func (c *Client) flushPending(ctx context.Context) {
	c.pendingMu.Lock()
	now := time.Now()
	frames := make([]pendingFrame, 0, len(c.pending))
	for id, f := range c.pending {
		if now.Sub(f.createdAt) > pendingResultTTL {
			delete(c.pending, id)
			continue
		}
		frames = append(frames, f)
	}
	c.pendingMu.Unlock()

	for _, f := range frames {
		sendCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		err := c.Send(sendCtx, f.event, f.payload)
		cancel()
		if err != nil {
			c.logger.Warn("failed to flush buffered task event on reconnect",
				"task_id", f.taskID,
				"event", f.event,
				"error", err,
			)
			return
		}
		c.logger.Info("flushed buffered task event after reconnect",
			"task_id", f.taskID,
			"event", f.event,
		)
	}
}
