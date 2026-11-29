#ifndef ORBIT_IDENTITY_CONFIG_HPP
#define ORBIT_IDENTITY_CONFIG_HPP

#include <cmath>
#include "MaskConfig.hpp"

namespace orbit {

struct NumericConfig {
  bool valid;
  bool enabled;
  double value;
};

inline NumericConfig ReadNumericConfig(std::string_view enabledKey,
                                       std::string_view valueKey,
                                       double minimum, double maximum) {
  const auto* enabled = MaskConfig::Find(enabledKey);
  if (!enabled) return {true, false, 0};
  if (!enabled->is_boolean()) return {false, false, 0};
  if (!enabled->get<bool>()) return {true, false, 0};
  const auto* value = MaskConfig::Find(valueKey);
  if (!value || !value->is_number()) return {false, true, 0};
  // get<double> handles unsigned JSON without first narrowing through int64.
  const double number = value->get<double>();
  return {std::isfinite(number) && number >= minimum && number <= maximum,
          true, number};
}

inline const NumericConfig& GeometryConfig() {
  static const auto config = ReadNumericConfig(
      "orbit.geometry.enabled", "orbit.geometry.factor", 0.000001, 4.0);
  return config;
}

inline const NumericConfig& WebGLConfig() {
  static const auto config = ReadNumericConfig(
      "orbit.webgl.enabled", "orbit.webgl.factor", 0.000001, 4.0);
  return config;
}

inline const NumericConfig& AudioConfig() {
  static const auto config = ReadNumericConfig(
      "orbit.audio.enabled", "orbit.audio.offset", -100.0, 100.0);
  return config;
}

}  // namespace orbit

#endif
