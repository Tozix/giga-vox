#!/bin/bash
# Install pyannote-rs wrapper CLI for diarization backend
# Usage: ./scripts/install_pyannote_rs.sh [--force]

set -euo pipefail

PYANNOTE_RS_VERSION="${PYANNOTE_RS_VERSION:-0.3.0}"
PYANNOTE_RS_MODELS_VERSION="${PYANNOTE_RS_MODELS_VERSION:-0.1.0}"
INSTALL_DIR="${INSTALL_DIR:-${HOME}/.local/bin}"
CACHE_ROOT="${PYANNOTE_RS_CACHE_DIR:-${XDG_CACHE_HOME:-${HOME}/.cache}/giga-vox/pyannote-rs}"
FORCE="${1:-}"

REPO_OWNER="thewh1teagle"
REPO_NAME="pyannote-rs"
SOURCE_DIR="${CACHE_ROOT}/v${PYANNOTE_RS_VERSION}"
WRAPPER_PATH="${INSTALL_DIR}/pyannote-rs"
EXAMPLE_NAME="giga_vox_diarize"
EXAMPLE_SRC="${SOURCE_DIR}/examples/${EXAMPLE_NAME}.rs"
EXAMPLE_BIN="${SOURCE_DIR}/target/release/examples/${EXAMPLE_NAME}"
REPO_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}.git"
MODELS_BASE_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/v${PYANNOTE_RS_MODELS_VERSION}"
KNF_CMAKELISTS="${SOURCE_DIR}/crates/knf-rs/sys/knf/CMakeLists.txt"

require_cmd() {
    if ! command -v "$1" >/dev/null 2>&1; then
        echo "ERROR: required command not found: $1" >&2
        exit 1
    fi
}

require_libclang() {
    if ldconfig -p 2>/dev/null | grep -Eq 'libclang(-[0-9]+)?\.so'; then
        return 0
    fi

    echo "ERROR: libclang shared library not found." >&2
    echo "Install dependencies first:" >&2
    echo "  sudo apt-get install -y clang libclang-dev" >&2
    exit 1
}

download_if_missing() {
    local url="$1"
    local out="$2"

    if [ -f "$out" ] && [ -s "$out" ]; then
        return 0
    fi

    echo "Downloading $(basename "$out") ..."
    curl -L --fail -o "$out" "$url"
}

if command -v pyannote-rs >/dev/null 2>&1 && [ -z "$FORCE" ]; then
    echo "pyannote-rs already installed: $(which pyannote-rs)"
    pyannote-rs --version || true
    exit 0
fi

echo "=== Installing pyannote-rs wrapper v${PYANNOTE_RS_VERSION} ==="

require_cmd curl
require_cmd git
require_cmd cargo
require_cmd python3
require_cmd cmake
require_cmd clang
require_libclang

mkdir -p "$INSTALL_DIR"
mkdir -p "$CACHE_ROOT"

if [ -n "$FORCE" ]; then
    rm -rf "$SOURCE_DIR"
fi

if [ ! -d "$SOURCE_DIR/.git" ]; then
    rm -rf "$SOURCE_DIR"
    echo "Cloning ${REPO_URL} (tag v${PYANNOTE_RS_VERSION}) with submodules ..."
    git clone \
        --branch "v${PYANNOTE_RS_VERSION}" \
        --depth 1 \
        --recurse-submodules \
        --shallow-submodules \
        "$REPO_URL" \
        "$SOURCE_DIR"
fi

if [ ! -f "$KNF_CMAKELISTS" ]; then
    echo "Initializing missing submodules ..."
    git -C "$SOURCE_DIR" submodule sync --recursive
    git -C "$SOURCE_DIR" submodule update --init --recursive --depth 1
fi

cat > "$EXAMPLE_SRC" <<'EOF'
use pyannote_rs::{get_segments, read_wav, EmbeddingExtractor};

#[derive(Clone)]
struct Turn {
    start: f64,
    end: f64,
    embedding: Vec<f32>,
}

#[derive(Clone)]
struct LabeledTurn {
    start: f64,
    end: f64,
    speaker: usize,
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    let mut dot = 0.0_f32;
    let mut norm_a = 0.0_f32;
    let mut norm_b = 0.0_f32;

    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }

    if norm_a <= 1e-12 || norm_b <= 1e-12 {
        return -1.0;
    }

    dot / (norm_a.sqrt() * norm_b.sqrt())
}

fn normalize(values: &mut [f32]) {
    let norm = values.iter().map(|value| value * value).sum::<f32>().sqrt();
    if norm <= 1e-12 {
        return;
    }
    for value in values.iter_mut() {
        *value /= norm;
    }
}

fn centroid(embeddings: &[Vec<f32>], indices: &[usize], fallback: &[f32]) -> Vec<f32> {
    if indices.is_empty() {
        return fallback.to_vec();
    }

    let mut acc = vec![0.0_f32; fallback.len()];
    for &idx in indices {
        for (dst, src) in acc.iter_mut().zip(embeddings[idx].iter()) {
            *dst += *src;
        }
    }

    let scale = 1.0_f32 / (indices.len() as f32);
    for value in acc.iter_mut() {
        *value *= scale;
    }
    normalize(&mut acc);
    acc
}

fn init_centroids(embeddings: &[Vec<f32>], k: usize) -> Vec<Vec<f32>> {
    if embeddings.is_empty() {
        return Vec::new();
    }
    if k <= 1 || embeddings.len() == 1 {
        return vec![embeddings[0].clone()];
    }

    let mut first = 0usize;
    let mut second = 1usize;
    let mut best_distance = f32::MIN;
    for i in 0..embeddings.len() {
        for j in (i + 1)..embeddings.len() {
            let distance = 1.0 - cosine_similarity(&embeddings[i], &embeddings[j]);
            if distance > best_distance {
                best_distance = distance;
                first = i;
                second = j;
            }
        }
    }

    let mut centroids = vec![embeddings[first].clone(), embeddings[second].clone()];
    while centroids.len() < k {
        let mut best_idx = 0usize;
        let mut best_score = f32::MIN;
        for (idx, embedding) in embeddings.iter().enumerate() {
            let min_distance = centroids
                .iter()
                .map(|centroid| 1.0 - cosine_similarity(embedding, centroid))
                .fold(f32::MAX, f32::min);
            if min_distance > best_score {
                best_score = min_distance;
                best_idx = idx;
            }
        }
        centroids.push(embeddings[best_idx].clone());
    }

    centroids
}

fn cluster_embeddings(embeddings: &[Vec<f32>], k: usize) -> Vec<usize> {
    if embeddings.is_empty() {
        return Vec::new();
    }
    if k <= 1 || embeddings.len() == 1 {
        return vec![0; embeddings.len()];
    }

    let k = k.min(embeddings.len()).max(2);
    let mut centroids = init_centroids(embeddings, k);
    let mut labels = vec![0usize; embeddings.len()];

    for _ in 0..12 {
        let mut changed = false;
        for (idx, embedding) in embeddings.iter().enumerate() {
            let mut best_label = 0usize;
            let mut best_score = f32::MIN;
            for (label, centroid) in centroids.iter().enumerate() {
                let score = cosine_similarity(embedding, centroid);
                if score > best_score {
                    best_score = score;
                    best_label = label;
                }
            }
            if labels[idx] != best_label {
                labels[idx] = best_label;
                changed = true;
            }
        }

        let previous = centroids.clone();
        for label in 0..k {
            let members: Vec<usize> = labels
                .iter()
                .enumerate()
                .filter_map(|(idx, current)| if *current == label { Some(idx) } else { None })
                .collect();
            centroids[label] = centroid(embeddings, &members, &previous[label]);
        }

        if !changed {
            break;
        }
    }

    labels
}

fn smooth_labels(labels: &mut [usize]) {
    if labels.len() < 3 {
        return;
    }

    let original = labels.to_vec();
    for idx in 1..(labels.len() - 1) {
        let prev = original[idx - 1];
        let cur = original[idx];
        let next = original[idx + 1];
        if prev == next && cur != prev {
            labels[idx] = prev;
        }
    }
}

fn merge_turns(turns: Vec<LabeledTurn>) -> Vec<LabeledTurn> {
    if turns.is_empty() {
        return turns;
    }

    let mut merged: Vec<LabeledTurn> = Vec::with_capacity(turns.len());
    for turn in turns {
        if let Some(prev) = merged.last_mut() {
            if prev.speaker == turn.speaker && turn.start - prev.end <= 0.15 {
                prev.end = turn.end;
                continue;
            }
        }
        merged.push(turn);
    }

    let mut idx = 1usize;
    while idx + 1 < merged.len() {
        let duration = merged[idx].end - merged[idx].start;
        if duration <= 0.60
            && merged[idx - 1].speaker == merged[idx + 1].speaker
            && merged[idx].start - merged[idx - 1].end <= 0.20
            && merged[idx + 1].start - merged[idx].end <= 0.20
        {
            let end = merged[idx + 1].end;
            merged[idx - 1].end = end;
            merged.remove(idx + 1);
            merged.remove(idx);
            continue;
        }
        idx += 1;
    }

    merged
}

fn parse_usize(value: Option<String>) -> Option<usize> {
    value.and_then(|raw| raw.parse::<usize>().ok())
}

fn main() {
    let mut args = std::env::args().skip(1);
    let audio_path = args.next().expect("Please specify audio file");
    let num_speakers = parse_usize(args.next()).filter(|value| *value > 0);
    let max_speakers = parse_usize(args.next()).filter(|value| *value > 0);

    let (samples, sample_rate) = read_wav(&audio_path).expect("Failed to read wav");
    let mut extractor = EmbeddingExtractor::new("wespeaker_en_voxceleb_CAM++.onnx")
        .expect("Failed to load embedding model");
    let segments = get_segments(&samples, sample_rate, "segmentation-3.0.onnx")
        .expect("Failed to run segmentation");

    let mut turns: Vec<Turn> = Vec::new();
    for segment in segments {
        let Ok(segment) = segment else {
            continue;
        };
        if segment.end - segment.start < 0.20 {
            continue;
        }
        let Ok(embedding) = extractor.compute(&segment.samples) else {
            continue;
        };
        let mut embedding_vec: Vec<f32> = embedding.collect();
        if embedding_vec.is_empty() {
            continue;
        }
        normalize(&mut embedding_vec);
        turns.push(Turn {
            start: segment.start,
            end: segment.end,
            embedding: embedding_vec,
        });
    }

    if turns.is_empty() {
        println!("{{\"segments\":[]}}");
        return;
    }

    let embeddings: Vec<Vec<f32>> = turns.iter().map(|turn| turn.embedding.clone()).collect();
    let requested = num_speakers.or(max_speakers).unwrap_or(2);
    let cluster_count = requested.max(1).min(embeddings.len());
    let mut labels = cluster_embeddings(&embeddings, cluster_count);
    smooth_labels(&mut labels);

    let labeled: Vec<LabeledTurn> = turns
        .iter()
        .zip(labels.iter())
        .map(|(turn, label)| LabeledTurn {
            start: turn.start,
            end: turn.end,
            speaker: label + 1,
        })
        .collect();
    let merged = merge_turns(labeled);

    print!("{{\"segments\":[");
    for (idx, turn) in merged.iter().enumerate() {
        if idx > 0 {
            print!(",");
        }
        print!(
            "{{\"start\":{:.3},\"end\":{:.3},\"speaker\":\"SPEAKER_{:02}\"}}",
            turn.start,
            turn.end,
            turn.speaker,
        );
    }
    println!("]}}");
}
EOF

download_if_missing \
    "${MODELS_BASE_URL}/segmentation-3.0.onnx" \
    "${SOURCE_DIR}/segmentation-3.0.onnx"
download_if_missing \
    "${MODELS_BASE_URL}/wespeaker_en_voxceleb_CAM++.onnx" \
    "${SOURCE_DIR}/wespeaker_en_voxceleb_CAM++.onnx"

echo "Building pyannote-rs example binary ..."
cargo build --locked --release --manifest-path "${SOURCE_DIR}/Cargo.toml" --example "$EXAMPLE_NAME"

if [ ! -x "$EXAMPLE_BIN" ]; then
    echo "ERROR: built example binary not found: $EXAMPLE_BIN" >&2
    exit 1
fi

cat > "$WRAPPER_PATH" <<EOF
#!/usr/bin/env python3
import json
import os
import subprocess
import sys

VERSION = ${PYANNOTE_RS_VERSION@Q}
WORK_DIR = ${SOURCE_DIR@Q}
EXAMPLE_BIN = ${EXAMPLE_BIN@Q}


def usage() -> None:
    print(
        "Usage: pyannote-rs diarize --input <audio.wav> [--output result.json] [--num-speakers N] [--max-speakers N]",
        file=sys.stderr,
    )


def parse_args(argv: list[str]) -> tuple[str, str | None, str | None, str | None]:
    if argv and argv[0] in {"diarize", "infer"}:
        argv = argv[1:]

    audio_path = None
    output_path = None
    num_speakers = None
    max_speakers = None
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg in {"--help", "-h"}:
            usage()
            sys.exit(0)
        if arg in {"--version", "-V"}:
            print(f"pyannote-rs wrapper v{VERSION}")
            sys.exit(0)
        if arg in {
            "--input",
            "--audio",
            "--output",
            "--model",
            "--output-format",
            "--format",
            "--num-speakers",
            "--max-speakers",
        }:
            if i + 1 >= len(argv):
                print(f"Missing value for {arg}", file=sys.stderr)
                sys.exit(2)
            value = argv[i + 1]
            if arg in {"--input", "--audio"}:
                audio_path = value
            elif arg == "--output":
                output_path = value
            elif arg == "--num-speakers":
                num_speakers = value
            elif arg == "--max-speakers":
                max_speakers = value
            i += 2
            continue
        if arg.startswith("-"):
            i += 1
            continue
        if audio_path is None:
            audio_path = arg
        i += 1

    if not audio_path:
        usage()
        sys.exit(2)

    return audio_path, output_path, num_speakers, max_speakers


def main() -> int:
    audio_path, output_path, num_speakers, max_speakers = parse_args(sys.argv[1:])

    if not os.path.exists(EXAMPLE_BIN):
        print(
            f"Built example binary not found: {EXAMPLE_BIN}. Re-run scripts/install_pyannote_rs.sh --force",
            file=sys.stderr,
        )
        return 1

    cmd = [EXAMPLE_BIN, audio_path]
    if num_speakers:
        cmd.append(str(num_speakers))
    elif max_speakers:
        cmd.extend(["0", str(max_speakers)])

    proc = subprocess.run(
        cmd,
        cwd=WORK_DIR,
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        if proc.stderr:
            sys.stderr.write(proc.stderr)
        if proc.stdout:
            sys.stderr.write(proc.stdout)
        return proc.returncode

    payload = json.loads(proc.stdout)
    if output_path:
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
    else:
        print(json.dumps(payload, ensure_ascii=False))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
EOF

chmod +x "$WRAPPER_PATH"

echo "=== Installed pyannote-rs wrapper ==="
echo "Wrapper: ${WRAPPER_PATH}"
echo "Example: ${EXAMPLE_BIN}"
"$WRAPPER_PATH" --version || true
echo ""
echo "Add to your .env:"
echo "PYANNOTE_RS_BINARY=${WRAPPER_PATH}"
