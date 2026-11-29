#ifndef ORBIT_CANVAS_PIXEL_OFFSET_H
#define ORBIT_CANVAS_PIXEL_OFFSET_H

#include <cstddef>
#include <cstdint>
#include <limits>

namespace orbit::canvas {

struct PixelOffset {
  std::size_t startRow;
  std::size_t startColumn;
  std::size_t maxCandidates;
  std::int8_t delta;
};

struct PixelOffsetResult {
  bool valid;
  std::size_t candidates;
  std::size_t changed;
};

// The caller supplies a writable copy, never a live rendering surface. The
// component is explicit because export and readback may use different layouts.
inline PixelOffsetResult ApplyPixelOffset(
    std::uint8_t* bytes, std::size_t byteLength, std::size_t width,
    std::size_t height, std::size_t stride, std::size_t component,
    const PixelOffset& config) {
  constexpr auto maxSize = std::numeric_limits<std::size_t>::max();
  if (component >= 4 || width > maxSize / 4) {
    return {false, 0, 0};
  }
  const auto rowBytes = width * 4;
  if (stride < rowBytes) {
    return {false, 0, 0};
  }
  if (height == 0 || width == 0) {
    return {true, 0, 0};
  }
  // The last row need not include unused padding. Validate before any write,
  // including when the requested starting coordinates are outside the image.
  if ((height - 1) > (maxSize - rowBytes) / stride) {
    return {false, 0, 0};
  }
  const auto required = (height - 1) * stride + rowBytes;
  if (!bytes || byteLength < required) {
    return {false, 0, 0};
  }
  PixelOffsetResult result{true, 0, 0};
  if (config.startRow >= height || config.startColumn >= width) {
    return result;
  }
  for (auto row = config.startRow; row < height; ++row) {
    for (auto column = config.startColumn; column < width; ++column) {
      if (result.candidates == config.maxCandidates) {
        return result;
      }
      auto& value = bytes[row * stride + column * 4 + component];
      if (value == 0 || value == 255) {
        continue;
      }
      ++result.candidates;
      const int sum = static_cast<int>(value) + static_cast<int>(config.delta);
      if (sum >= 0 && sum <= 255 && sum != value) {
        value = static_cast<std::uint8_t>(sum);
        ++result.changed;
      }
    }
  }
  return result;
}

}  // namespace orbit::canvas

#endif
