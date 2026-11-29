// Copyright 2026 Orbit contributors. Independent Chromium integration.
#ifndef ORBIT_CHROMIUM_IDENTITY_HPP
#define ORBIT_CHROMIUM_IDENTITY_HPP

#include <cmath>
#include <cstdint>

#include "base/check.h"
#include "base/check_op.h"
#include "base/environment.h"
#include "base/json/json_reader.h"
#include "third_party/blink/renderer/platform/orbit_numeric_transforms.h"
#include "ui/gfx/geometry/rect_f.h"

namespace orbit_chromium {

struct IdentityConfig {
  bool geometry_enabled = false;
  double geometry_factor = 1.0;
  bool audio_enabled = false;
  double audio_offset = 0.0;
  bool webgl_enabled = false;
  double webgl_factor = 1.0;
  bool canvas_enabled = false;
  uint32_t canvas_row = 0;
  uint32_t canvas_column = 0;
  uint32_t canvas_candidates = 0;
  int8_t canvas_delta = 0;
};

inline IdentityConfig ReadIdentityConfig() {
  auto environment = base::Environment::Create();
  auto raw = environment->GetVar("ORBIT_CHROMIUM_IDENTITY");
  if (!raw.has_value())
    return {};
  CHECK_LE(raw->size(), 4096u);
  auto parsed = base::JSONReader::Read(*raw, base::JSON_PARSE_RFC);
  CHECK(parsed.has_value());
  CHECK(parsed->is_dict());
  const auto& values = parsed->GetDict();
  CHECK_EQ(values.size(), 11u);
  auto geometry_enabled = values.FindBool("geometry.enabled");
  auto geometry_factor = values.FindDouble("geometry.factor");
  auto audio_enabled = values.FindBool("audio.enabled");
  auto audio_offset = values.FindDouble("audio.offset");
  auto webgl_enabled = values.FindBool("webgl.enabled");
  auto webgl_factor = values.FindDouble("webgl.factor");
  auto canvas_enabled = values.FindBool("canvas.enabled");
  auto canvas_delta = values.FindInt("canvas.delta");
  const auto read_count = [&values](const char* name) -> uint32_t {
    auto value = values.FindDouble(name);
    CHECK(value.has_value());
    CHECK(std::isfinite(*value));
    CHECK_GE(*value, 0.0);
    CHECK_LE(*value, 4294967295.0);
    CHECK_EQ(std::trunc(*value), *value);
    return static_cast<uint32_t>(*value);
  };
  CHECK(geometry_enabled.has_value());
  CHECK(geometry_factor.has_value());
  CHECK(audio_enabled.has_value());
  CHECK(audio_offset.has_value());
  CHECK(std::isfinite(*geometry_factor));
  CHECK_GT(*geometry_factor, 0.0);
  CHECK_LE(*geometry_factor, 4.0);
  CHECK(std::isfinite(*audio_offset));
  CHECK_GE(*audio_offset, -100.0);
  CHECK_LE(*audio_offset, 100.0);
  CHECK(webgl_enabled.has_value());
  CHECK(webgl_factor.has_value());
  CHECK(std::isfinite(*webgl_factor));
  CHECK_GT(*webgl_factor, 0.0);
  CHECK_LE(*webgl_factor, 4.0);
  CHECK(canvas_enabled.has_value());
  CHECK(canvas_delta.has_value());
  CHECK_GE(*canvas_delta, -128);
  CHECK_LE(*canvas_delta, 127);
  return {*geometry_enabled, *geometry_factor, *audio_enabled, *audio_offset,
          *webgl_enabled, *webgl_factor, *canvas_enabled,
          read_count("canvas.startRow"), read_count("canvas.startColumn"),
          read_count("canvas.maxCandidates"), static_cast<int8_t>(*canvas_delta)};
}

inline const IdentityConfig& Config() {
  static const IdentityConfig config = ReadIdentityConfig();
  return config;
}

inline gfx::RectF TransformRectangle(const gfx::RectF& rectangle) {
  if (!Config().geometry_enabled)
    return rectangle;
  const auto scaled = orbit::ScaleRectangle(
      {rectangle.x(), rectangle.y(), rectangle.width(), rectangle.height()},
      Config().geometry_factor);
  return gfx::RectF(scaled.x, scaled.y, scaled.width, scaled.height);
}

inline float WaveformSampleRate(float sample_rate) {
  if (!Config().audio_enabled)
    return sample_rate;
  return static_cast<float>(static_cast<double>(sample_rate) +
                            Config().audio_offset);
}

}  // namespace orbit_chromium
#endif
