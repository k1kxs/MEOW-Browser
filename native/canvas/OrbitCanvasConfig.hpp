#ifndef ORBIT_CANVAS_CONFIG_HPP
#define ORBIT_CANVAS_CONFIG_HPP

#include "MaskConfig.hpp"
#include "PixelOffset.h"

namespace orbit::canvas {

inline bool OffsetEnabled() {
  static const bool enabled = MaskConfig::GetBool("orbit.canvas.enabled");
  return enabled;
}

inline const std::optional<PixelOffset>& OffsetConfig() {
  static const std::optional<PixelOffset> config = []() -> std::optional<PixelOffset> {
    // Validate in the original JSON width: the generic uint32/int32 getters
    // narrow large JSON integers before the caller can check their range.
    const auto readCount = [](std::string_view key) -> std::optional<std::uint32_t> {
      const auto value = MaskConfig::GetUint64(key);
      if (!value || *value > std::numeric_limits<std::uint32_t>::max()) {
        return std::nullopt;
      }
      return static_cast<std::uint32_t>(*value);
    };
    const auto row = readCount("orbit.canvas.startRow");
    const auto column = readCount("orbit.canvas.startColumn");
    const auto count = readCount("orbit.canvas.maxCandidates");
    const auto* delta = MaskConfig::Find("orbit.canvas.delta");
    if (!row || !column || !count || !delta || !delta->is_number_integer()) {
      return std::nullopt;
    }
    if (delta->is_number_unsigned() && delta->get<std::uint64_t>() > 127) {
      return std::nullopt;
    }
    const auto signedDelta = delta->get<std::int64_t>();
    if (signedDelta < -128 || signedDelta > 127) {
      return std::nullopt;
    }
    return PixelOffset{*row, *column, *count, static_cast<std::int8_t>(signedDelta)};
  }();
  return config;
}

inline bool OffsetCopiedPixels(std::uint8_t* bytes, std::size_t length,
                               std::size_t width, std::size_t height,
                               std::size_t stride) {
  const auto& config = OffsetConfig();
  return config && ApplyPixelOffset(bytes, length, width, height, stride, 3,
                                    *config).valid;
}

}  // namespace orbit::canvas

#endif
