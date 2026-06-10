#!/usr/bin/env bash
# shellcheck disable=SC2034  # vars set here are consumed in install.sh after sourcing
# gpu.sh — enable GPU offload for qmd per detected vendor. Fail-open: GPU failure must NOT break
# the memory install. Sets GPU_ENABLED=1 on success (drives the .gpu flag + FORCE_CPU line).
# shellcheck shell=bash

enable_gpu() {
  GPU_ENABLED=0
  if [ "${WANT_GPU:-1}" != "1" ]; then
    log "GPU disabled by flag (--no-gpu) → CPU mode"; return 0
  fi
  case "$GPU_VENDOR" in
    intel) _gpu_intel_vulkan ;;
    nvidia) _gpu_nvidia_cuda ;;
    amd)    _gpu_amd_vulkan ;;
    *)      log "no GPU detected → CPU mode" ;;
  esac
}

_verify_vulkan() {
  command -v vulkaninfo >/dev/null 2>&1 || { warn "vulkaninfo missing; cannot verify Vulkan"; return 1; }
  if vulkaninfo --summary 2>/dev/null | grep -qiE 'deviceType.*(INTEGRATED|DISCRETE)_GPU'; then
    local name; name="$(vulkaninfo --summary 2>/dev/null | grep -m1 -i deviceName | sed 's/.*= //')"
    ok "Vulkan device visible: ${name:-unknown}"; return 0
  fi
  warn "Vulkan loader found no GPU device"; return 1
}

_gpu_intel_vulkan() {
  log "Intel iGPU → enabling Vulkan (Mesa ANV)"
  case "$PKG_MGR" in
    apt)    pkg_install mesa-vulkan-drivers vulkan-tools libvulkan1 ;;
    dnf)    pkg_install mesa-vulkan-drivers vulkan-tools ;;
    pacman) pkg_install vulkan-intel vulkan-tools vulkan-icd-loader ;;
    zypper) pkg_install libvulkan_intel vulkan-tools ;;
    *)      warn "install Intel Vulkan driver + vulkan-tools manually" ;;
  esac
  if [ "$DRY_RUN" = "1" ]; then log "[dry-run] would verify vulkaninfo"; GPU_ENABLED=1; return 0; fi
  if _verify_vulkan; then GPU_ENABLED=1
  else warn "Vulkan not verified → staying on CPU (fail-open)"; fi
}

_gpu_amd_vulkan() {
  log "AMD GPU → enabling Vulkan (Mesa RADV)"
  case "$PKG_MGR" in
    apt)    pkg_install mesa-vulkan-drivers vulkan-tools libvulkan1 ;;
    dnf)    pkg_install mesa-vulkan-drivers vulkan-tools ;;
    pacman) pkg_install vulkan-radeon vulkan-tools vulkan-icd-loader ;;
    *)      warn "install AMD Vulkan driver + vulkan-tools manually" ;;
  esac
  if [ "$DRY_RUN" = "1" ]; then GPU_ENABLED=1; return 0; fi
  if _verify_vulkan; then GPU_ENABLED=1; else warn "Vulkan not verified → CPU"; fi
}

_gpu_nvidia_cuda() {
  # UNTESTED on this reference host (Intel-only). node-llama-cpp ships a CUDA prebuilt; with the
  # NVIDIA driver + CUDA runtime present, qmd's auto device mode should select it.
  log "NVIDIA GPU → relying on node-llama-cpp CUDA backend (UNTESTED path)"
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
    ok "nvidia-smi OK; qmd should auto-select CUDA. If not, see node-llama-cpp CUDA docs."
    GPU_ENABLED=1
  else
    warn "nvidia-smi not working → CPU mode"
  fi
}
