// Copyright 2026 Orbit contributors. Independent Chromium integration.
#ifndef ORBIT_CHROMIUM_UPLOAD_HPP
#define ORBIT_CHROMIUM_UPLOAD_HPP

#include <algorithm>
#include <memory>
#include <span>

#include "base/compiler_specific.h"
#include "base/process/memory.h"
#include "third_party/blink/renderer/platform/orbit_identity.h"

namespace orbit_chromium {

using UploadCopy = std::unique_ptr<uint8_t, base::UncheckedFreeDeleter>;

inline UploadCopy CopyFloatUpload(const void* source, size_t length,
                                  orbit::FloatElement type) {
  void* allocation = nullptr;
  if (!source || !length || !base::UncheckedMalloc(length, &allocation))
    return {};
  UploadCopy copy(static_cast<uint8_t*>(allocation));
  // SAFETY: WebGL validated the source length and allocation owns length bytes.
  auto input = UNSAFE_BUFFERS(std::span(static_cast<const uint8_t*>(source), length));
  auto output = UNSAFE_BUFFERS(std::span(copy.get(), length));
  std::ranges::copy(input, output.begin());
  if (!orbit::ScaleFloatElements(copy.get(), length, type, Config().webgl_factor))
    return {};
  return copy;
}

}  // namespace orbit_chromium
#endif
