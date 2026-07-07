#!/usr/bin/env bash
# shellcheck disable=SC2034  # vars set here are consumed in install.sh after sourcing
# gpu.sh — enable GPU offload for qmd per detected vendor. Fail-open: GPU failure must NOT break
# the memory install. Sets GPU_ENABLED=1 on success (drives the .gpu flag + FORCE_CPU line).
# shellcheck shell=bash

enable_gpu() {
  GPU_ENABLED=0
  VK_ICD_PIN=""   # if set, scripts pin Vulkan to this ICD (keeps qmd on the iGPU, off a discrete card)
  if [ "${WANT_GPU:-1}" != "1" ]; then
    log "GPU disabled by flag (--no-gpu) → CPU mode"; return 0
  fi
  # --igpu: force the integrated GPU (Vulkan) even when a discrete NVIDIA card is present, so the discrete
  # GPU stays reserved (e.g. for a llama.cpp inference server) instead of qmd's Vulkan auto-grabbing it.
  if [ "${FORCE_IGPU:-0}" = "1" ]; then
    GPU_VENDOR="$(_detect_igpu_vendor)"
    log "--igpu: forcing integrated GPU via Vulkan (vendor: $GPU_VENDOR)"
  fi
  case "$GPU_VENDOR" in
    intel) _gpu_intel_vulkan ;;
    nvidia) _gpu_nvidia_cuda ;;
    amd)    _gpu_amd_vulkan ;;
    *)      log "no GPU detected → CPU mode" ;;
  esac
}

# Integrated-GPU vendor (intel|amd|none), ignoring any discrete NVIDIA card.
_detect_igpu_vendor() {
  [ -e /dev/dri/renderD128 ] || { echo none; return; }
  local vga; vga="$(lspci 2>/dev/null | grep -iE 'vga|3d|display')"
  if   printf '%s' "$vga" | grep -qi intel; then echo intel
  elif printf '%s' "$vga" | grep -qiE 'amd|ati|radeon'; then echo amd
  else echo intel; fi
}

# Locate a Vulkan ICD json by vendor; echoes the path or nothing.
_vk_icd_path() {
  local pat; case "$1" in intel) pat='intel_icd' ;; amd) pat='radeon_icd' ;; *) return 1 ;; esac
  local d f
  for d in /usr/share/vulkan/icd.d /etc/vulkan/icd.d "$HOME/.local/share/vulkan/icd.d"; do
    for f in "$d/${pat}"*.json; do [ -e "$f" ] && { echo "$f"; return 0; }; done
  done
  return 1
}

# True if a discrete NVIDIA Vulkan ICD is also installed (so Vulkan would enumerate the dGPU).
_nvidia_icd_present() {
  local d f
  for d in /usr/share/vulkan/icd.d /etc/vulkan/icd.d; do
    for f in "$d"/nvidia_icd*.json; do [ -e "$f" ] && return 0; done
  done
  return 1
}

# When an iGPU (intel|amd) is enabled via Vulkan AND a discrete NVIDIA ICD coexists, pin the loader to the
# iGPU's ICD so node-llama-cpp's `device: auto` can't drift onto the discrete card.
_maybe_pin_igpu() {
  _nvidia_icd_present || return 0
  local icd; icd="$(_vk_icd_path "$1")" || return 0
  [ -n "$icd" ] || return 0
  VK_ICD_PIN="$icd"
  log "Discrete NVIDIA GPU also present → pinning qmd Vulkan to the iGPU ICD ($icd)"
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
  if [ "$DRY_RUN" = "1" ]; then log "[dry-run] would verify vulkaninfo"; GPU_ENABLED=1; _maybe_pin_igpu intel; return 0; fi
  if _verify_vulkan; then GPU_ENABLED=1; _maybe_pin_igpu intel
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
  if [ "$DRY_RUN" = "1" ]; then GPU_ENABLED=1; _maybe_pin_igpu amd; return 0; fi
  if _verify_vulkan; then GPU_ENABLED=1; _maybe_pin_igpu amd; else warn "Vulkan not verified → CPU"; fi
}

_gpu_nvidia_cuda() {
  # CUDA-for-qmd is unverified on the reference host by CHOICE, not for lack of hardware: the box has an
  # RTX 3090 (eGPU) but it's reserved for inference, so qmd is pinned to the Intel iGPU (see --igpu) and
  # never reaches this branch. node-llama-cpp ships a CUDA prebuilt; with the NVIDIA driver + CUDA runtime
  # present, qmd's auto device mode should select it on a box where you DO want qmd on the NVIDIA card.
  log "NVIDIA GPU → relying on node-llama-cpp CUDA backend (unverified for qmd here; card is inference-reserved)"
  if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
    ok "nvidia-smi OK; qmd should auto-select CUDA. If not, see node-llama-cpp CUDA docs."
    GPU_ENABLED=1
  else
    warn "nvidia-smi not working → CPU mode"
  fi
}
