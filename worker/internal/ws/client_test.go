package ws

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/tozix/giga-vox/worker/internal/config"
	"github.com/tozix/giga-vox/worker/internal/resources"
)

func TestClientProtocolRegisterOfferRejectAcceptResult(t *testing.T) {
	receivedCh := make(chan Envelope, 16)
	authHeaderCh := make(chan string, 1)
	nodeIDHeaderCh := make(chan string, 1)
	serverConnCh := make(chan *websocket.Conn, 1)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authHeaderCh <- r.Header.Get("Authorization")
		nodeIDHeaderCh <- r.Header.Get("X-Node-Id")

		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close(websocket.StatusNormalClosure, "done")
		serverConnCh <- conn

		ctx := r.Context()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var env Envelope
			if err := json.Unmarshal(data, &env); err == nil {
				receivedCh <- env
			}
		}
	}))
	defer srv.Close()

	cfg := &config.Config{
		MasterWSURL:             strings.Replace(srv.URL, "http://", "ws://", 1) + "/ws/node",
		NodeToken:               "test_node_token_1234567890",
		NodeID:                  "worker-test-1",
		MaxCPUCores:             2,
		MaxConcurrentJobs:       1,
		OnnxNumThreads:          2,
		FFmpegThreads:           1,
		MaxMemoryMB:             1536,
		MemoryAdmissionLimitPct: 85,
		HeartbeatIntervalSec:    60,
	}

	admission := resources.NewAdmissionControllerWithRSS(cfg, func() (int64, error) {
		return 256 * 1024 * 1024, nil
	})
	caps := WorkerCapabilities{
		Engine:            "sherpa-onnx",
		Runtime:           "go",
		Device:            "cpu",
		Models:            []string{"v4_rnnt"},
		DefaultModel:      "v4_rnnt",
		Diarization:       false,
		DiarizationReason: StrPtr("disabled_at_build"),
		VAD:               "silero",
		MaxConcurrentJobs: 1,
	}

	var client *Client
	client = NewClient(cfg, caps, admission, func(offer TaskOfferPayload) {
		admitted, reason := admission.TryAdmit(offer.TaskID, offer.DiarizationEnabled, false)
		if !admitted {
			_ = client.SendTaskReject(context.Background(), offer.TaskID, reason)
			return
		}
		defer admission.Release(offer.TaskID)
		_ = client.SendTaskAccept(context.Background(), offer.TaskID)
		_ = client.SendTaskResult(context.Background(), TaskResultPayload{
			TaskID:          offer.TaskID,
			TranscriptText:  "Тестовый текст.",
			TextLength:      15,
			ProcessingTime:  0.42,
			DurationSeconds: 2.5,
			ExtendedResult: ExtendedResult{
				RawText:        "тестовый текст",
				NormalizedText: "Тестовый текст.",
				ModelRequested: offer.Model,
				ModelResolved:  "v4_rnnt",
				Segments: []TranscriptSegment{
					{Start: 0, End: 2.5, Speaker: "Спикер 1", Text: "Тестовый текст."},
				},
			},
		})
	}, nil)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	runErrCh := make(chan error, 1)
	go func() {
		runErrCh <- client.Run(ctx)
	}()

	// 1. Verify upgrade auth headers
	select {
	case auth := <-authHeaderCh:
		if auth != "Bearer test_node_token_1234567890" {
			t.Fatalf("Authorization = %q", auth)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for WS dial")
	}
	if nid := <-nodeIDHeaderCh; nid != "worker-test-1" {
		t.Fatalf("X-Node-Id = %q, want worker-test-1", nid)
	}

	serverConn := <-serverConnCh

	// 2. Expect worker_register first
	regEnv := waitEvent(t, receivedCh, "worker_register")
	var reg WorkerRegisterPayload
	if err := json.Unmarshal(regEnv.Data, &reg); err != nil {
		t.Fatalf("unmarshal worker_register: %v", err)
	}
	if reg.NodeID != "worker-test-1" || reg.Version != config.WorkerVersion || reg.Capabilities.DefaultModel != "v4_rnnt" {
		t.Fatalf("unexpected worker_register: %+v", reg)
	}

	// 3. Send offer requiring diarization -> expect task_reject unsupported_diarization
	sendServerEvent(t, serverConn, "task_offer", TaskOfferPayload{
		TaskID:             "task-diar",
		AudioURL:           "http://master/api/internal/files/task-diar",
		DiarizationEnabled: true,
	})
	rejEnv := waitEvent(t, receivedCh, "task_reject")
	var rej TaskRejectPayload
	if err := json.Unmarshal(rejEnv.Data, &rej); err != nil {
		t.Fatal(err)
	}
	if rej.TaskID != "task-diar" || rej.Reason != string(resources.RejectUnsupportedDiarization) {
		t.Fatalf("unexpected task_reject: %+v", rej)
	}

	// 4. Send valid offer -> expect task_accept and task_result
	sendServerEvent(t, serverConn, "task_offer", TaskOfferPayload{
		TaskID:             "task-ok",
		AudioURL:           "http://master/api/internal/files/task-ok",
		Model:              "v4_rnnt",
		DiarizationEnabled: false,
	})
	accEnv := waitEvent(t, receivedCh, "task_accept")
	var acc TaskAcceptPayload
	_ = json.Unmarshal(accEnv.Data, &acc)
	if acc.TaskID != "task-ok" {
		t.Fatalf("unexpected task_accept: %+v", acc)
	}

	resEnv := waitEvent(t, receivedCh, "task_result")
	var res TaskResultPayload
	if err := json.Unmarshal(resEnv.Data, &res); err != nil {
		t.Fatal(err)
	}
	if res.TaskID != "task-ok" || res.TranscriptText != "Тестовый текст." || len(res.ExtendedResult.Segments) != 1 {
		t.Fatalf("unexpected task_result: %+v", res)
	}

	// 5. Send task_ack and verify pending queue clears
	sendServerEvent(t, serverConn, "task_ack", TaskAckPayload{TaskID: "task-ok", OK: true})
	time.Sleep(50 * time.Millisecond)

	client.pendingMu.Lock()
	pendingCount := len(client.pending)
	client.pendingMu.Unlock()
	if pendingCount != 0 {
		t.Fatalf("expected 0 pending results after task_ack, got %d", pendingCount)
	}

	cancel()
	<-runErrCh
}

func waitEvent(t *testing.T, ch <-chan Envelope, want string) Envelope {
	t.Helper()
	select {
	case env := <-ch:
		if env.Event != want {
			t.Fatalf("got event %q, want %q", env.Event, want)
		}
		return env
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for event %q", want)
		return Envelope{}
	}
}

func sendServerEvent(t *testing.T, conn *websocket.Conn, event string, data any) {
	t.Helper()
	frame, err := MarshalEnvelope(event, data)
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(context.Background(), websocket.MessageText, frame); err != nil {
		t.Fatal(err)
	}
}
