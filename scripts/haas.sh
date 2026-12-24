#!/usr/bin/env bash
# Builds the speech runtime for Windows, once for the CPU and once for Vulkan, into $1/cpu and $1/vulkan.
set -euo pipefail

out=$1
manifest=$(cygpath -m "$PWD/packaging/utf8.manifest")
work=$(cygpath -m "$RUNNER_TEMP/haas")
mkdir -p "$work"

commit=e8764a8b01a3db66b1260eb43b424c3a3536828a
curl -fsSL --retry 3 -o "$work/haas.tar.gz" "https://github.com/third-intelligence/Haas-ASR/archive/$commit.tar.gz"
echo "4a19b324c49e8eff792527393f080bd55a2b5cfa171e88b0ea602a178c8f0dc4  $work/haas.tar.gz" | sha256sum -c
tar -xzf "$(cygpath -u "$work/haas.tar.gz")" -C "$(cygpath -u "$work")"

sdk=1.4.370.0
curl -fsSL --retry 3 -o "$work/setup-sdk.exe" "https://sdk.lunarg.com/sdk/download/$sdk/windows/vulkansdk-windows-X64-$sdk.exe"
echo "05b984f7279c82b5e4cee9db326ade1f759230fa07a37f5f1f486f158f3a4102  $work/setup-sdk.exe" | sha256sum -c
"$work/setup-sdk.exe" --root "$(cygpath -w "$work/sdk")" --accept-licenses --default-answer --confirm-command install
VULKAN_SDK=$(cygpath -w "$work/sdk")
export VULKAN_SDK

for device in cpu vulkan; do
  # Without the manifest, Windows garbles paths with Japanese letters. The static runtime and no
  # OpenMP spare the user the Visual C++ redistributable.
  cmake -S "$work/Haas-ASR-$commit/ondevice/gguf" -B "$work/$device" \
    -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded \
    -DCMAKE_EXE_LINKER_FLAGS="/MANIFEST:EMBED /MANIFESTINPUT:$manifest" \
    -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF -DHAAS_GGUF_VULKAN="$([[ $device == vulkan ]] && echo ON || echo OFF)"
  cmake --build "$work/$device" --config Release --target haas-gguf --parallel
  mkdir -p "$out/$device"
  cp "$work/$device/Release/haas-gguf.exe" "$out/$device/"
done
