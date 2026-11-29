#ifndef ORBIT_GEOMETRY_HPP
#define ORBIT_GEOMETRY_HPP

#include "DOMRect.h"
#include "NumericTransforms.h"
#include "OrbitIdentityConfig.hpp"
#include "mozilla/Assertions.h"

namespace orbit {

inline void TransformGeometry(mozilla::dom::DOMRect& rect) {
  const auto& config = GeometryConfig();
  MOZ_RELEASE_ASSERT(config.valid, "Invalid Orbit geometry configuration");
  if (!config.enabled) return;
  const auto scaled = ScaleRectangle(
      {static_cast<float>(rect.X()), static_cast<float>(rect.Y()),
       static_cast<float>(rect.Width()), static_cast<float>(rect.Height())},
      config.value);
  rect.SetRect(scaled.x, scaled.y, scaled.width, scaled.height);
}

inline void TransformGeometry(mozilla::dom::DOMRectList& list) {
  for (uint32_t i = 0; i < list.Length(); ++i) {
    TransformGeometry(*list.Item(i));
  }
}

}  // namespace orbit

#endif
