# GPU offload (Vulkan / CUDA) and the shared-RAM model

qmd runs its GGUF models through `llama.cpp` (via `node-llama-cpp`), which can offload to a GPU. The
heavy recall paths — the 1.7B query-expansion model and the reranker — benefit enormously; the
always-on BM25 fast path uses no model and is unaffected.

## Reference result (Intel Arc, Meteor Lake)

On an Intel **Core Ultra 7 155H** with **Arc Graphics (Xe-LPG)** iGPU, enabling Vulkan took full hybrid
`query` from **110.7s → 5.7s (~19×)**. See [OPTIMIZATIONS.md](OPTIMIZATIONS.md) for the full table and
the per-call model-load finding.

## Intel iGPU (Arc / Xe) — Vulkan via Mesa ANV  ✅ tested

`node-llama-cpp` already ships a Vulkan backend; the only missing piece is usually the Intel Vulkan
driver (ICD). `install.sh` does this automatically when it detects an Intel render node; manually:

```bash
sudo apt install mesa-vulkan-drivers vulkan-tools libvulkan1   # Debian/Ubuntu
# Fedora:  sudo dnf install mesa-vulkan-drivers vulkan-tools
# Arch:    sudo pacman -S vulkan-intel vulkan-tools vulkan-icd-loader

vulkaninfo --summary | grep -iE 'deviceName|deviceType'        # expect Intel ... INTEGRATED_GPU
XDG_CACHE_HOME=$PREFIX/xdg-cache XDG_CONFIG_HOME=$PREFIX/xdg-config qmd doctor   # expect "GPU vulkan"
```

When `qmd doctor` reports `GPU vulkan; offloading enabled`, you're done — qmd's `auto` device mode
selects the Vulkan binary; no rebuild.

## Multi-GPU: iGPU + a discrete card (pinning) ✅ tested — production config on the reference host

If a discrete GPU (e.g. an NVIDIA card with its Vulkan ICD installed) co-exists with the iGPU, the Vulkan
loader enumerates **both**, and node-llama-cpp's `device: auto` **prefers the discrete card** (more VRAM).
That silently moves qmd's embed/rerank onto the discrete GPU — often undesirable when the discrete card is
reserved for something else (e.g. a llama.cpp inference server).

This is exactly the reference host's layout today: an Intel **Arc (Xe-LPG)** iGPU alongside a discrete
**NVIDIA RTX 3090** (eGPU over Thunderbolt 4). The 3090 is reserved for the fleet's `llama-swap`
inference server (dual Qwen3.6 models, host `:8081`), so qmd must **not** grab it. `install.sh --igpu`
pins qmd's Vulkan loader to the iGPU ICD; verified live — the qmd MCP entry in `~/.claude.json` carries
`VK_ICD_FILENAMES`/`VK_DRIVER_FILES` = `intel_icd.json`, keeping every embed/rerank on the Arc iGPU while
the 3090 stays dedicated to inference (and free to be powered down/hot-detached without touching qmd).

To keep qmd on the iGPU, pin the Vulkan loader to the iGPU's ICD:
```bash
# one card visible to qmd only — process-scoped, nothing else affected
export VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/intel_icd.json   # or radeon_icd.json for AMD
export VK_DRIVER_FILES=/usr/share/vulkan/icd.d/intel_icd.json    # newer loaders
qmd doctor   # expect ONLY the iGPU under "devices:"
```
`install.sh --igpu` does this for you: it forces the integrated GPU and writes the `VK_ICD_FILENAMES`/
`VK_DRIVER_FILES` pin into the generated scripts **and** the qmd MCP-server env. The installer also
**auto-pins** whenever it enables an iGPU and detects a discrete NVIDIA ICD alongside it. (`QMD_LLAMA_GPU`
selects the *backend* — vulkan/cuda — not the *device*, so it can't do this; `--no-gpu`/`QMD_FORCE_CPU`
only force CPU.)

## NVIDIA — CUDA via node-llama-cpp  ⚠️ implemented; not used for qmd on the reference host

The reference host now *does* have an NVIDIA GPU (RTX 3090 eGPU), but qmd deliberately does **not** run
on it — the card is reserved for inference and qmd is pinned to the Intel iGPU (see the pinning section
above). So the CUDA-for-qmd path remains unverified *here*, by choice, not for lack of hardware.

The path itself is implemented: with the NVIDIA driver + CUDA runtime installed and `nvidia-smi` working,
`node-llama-cpp`'s CUDA prebuilt is selected automatically by qmd's `auto` device mode. On a box where you
*want* qmd on the NVIDIA card, simply don't pass `--igpu` (and remove any `VK_ICD_FILENAMES` pin). If
`qmd doctor` still says CPU, consult the
[node-llama-cpp CUDA guide](https://node-llama-cpp.withcat.ai/guide/CUDA). `install.sh` detects NVIDIA
and reports status but does not install the proprietary driver for you.

> Note: two different backends are in play on this host. qmd's recall models run on **Vulkan → the Intel
> iGPU**. The separate `llama-swap` inference server runs on **CUDA → the RTX 3090**. They don't share a
> GPU; the pin is what keeps them apart.

## AMD — Vulkan via Mesa RADV  (best-effort)

`install.sh` installs `mesa-vulkan-drivers` and verifies with `vulkaninfo`. Same flow as Intel.

## The shared-RAM model (answering "does it eat half my RAM?")

Integrated GPUs have **no dedicated VRAM** — they use system RAM. What the tools report as "VRAM" (e.g.
~47 GB on a 96 GB box) is a **soft budget/ceiling**, not a reservation. Verified on the reference host:

- **Only ~128 MB is fixed** — the BIOS "stolen" framebuffer (`i915` `stolen-local`).
- The GPU can address essentially **all** system RAM on demand via the GTT, and those pages are
  **shrinkable** (reclaimable).
- **Actual consumption = the loaded models** (~0.6–2.4 GB here), allocated when a process loads them and
  **freed when that process exits**. Idle ⇒ ~0.

Implication: keeping a model **warm** (a persistent process) trades a few GB of resident RAM for skipping
the per-call load — cheap when you have tens of GB free. A discrete GPU instead has fixed VRAM (e.g. the
reference host's RTX 3090 = 24 GB) and far
higher bandwidth (so much bigger token-gen speedups), but caps model size at its VRAM; an iGPU with lots
of system RAM can load models far larger than any consumer discrete card, just slower.

## Reverting / forcing CPU

```bash
# Per invocation / globally for the stack:
export QMD_FORCE_CPU=1           # or pass --no-gpu to install.sh (writes this into the scripts)
# Remove the driver entirely:
sudo apt remove mesa-vulkan-drivers
```

The BM25 fast path is identical on CPU or GPU, so disabling the GPU never affects auto-inject recall —
only the latency of `deep`/`query`.

## Not used: the NPU

Meteor Lake also has an NPU ("AI Boost", ~11 TOPS), but `llama.cpp`/qmd cannot target it — that's an
OpenVINO/IPEX path, out of scope for this stack.
