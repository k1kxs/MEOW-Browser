#ifndef ORBIT_NUMERIC_TRANSFORMS_H
#define ORBIT_NUMERIC_TRANSFORMS_H

#include <cstddef>
#include <cstdint>
#include <cstring>

namespace orbit {

enum class FloatElement { Float32, Float64 };

// The caller owns an exclusively writable view. memcpy permits unaligned
// storage and avoids reinterpreting byte buffers through an aliased pointer.
inline bool ScaleFloatElements(void* bytes, std::size_t byteLength,
                               FloatElement type, double factor) {
  std::size_t elementSize;
  switch (type) {
    case FloatElement::Float32: elementSize = sizeof(float); break;
    case FloatElement::Float64: elementSize = sizeof(double); break;
    default: return false;
  }
  if (byteLength % elementSize || (!bytes && byteLength)) return false;
  auto* data = static_cast<std::uint8_t*>(bytes);
  for (std::size_t offset = 0; offset < byteLength; offset += elementSize) {
    if (type == FloatElement::Float32) {
      float value;
      std::memcpy(&value, data + offset, sizeof(value));
      value = static_cast<float>(static_cast<double>(value) * factor);
      std::memcpy(data + offset, &value, sizeof(value));
    } else {
      double value;
      std::memcpy(&value, data + offset, sizeof(value));
      value *= factor;
      std::memcpy(data + offset, &value, sizeof(value));
    }
  }
  return true;
}

struct FloatRectangle {
  float x;
  float y;
  float width;
  float height;
};

inline FloatRectangle ScaleRectangle(FloatRectangle rect, double factor) {
  const float scale = static_cast<float>(factor);
  constexpr float threshold = 0x1p-20f;
  const float width = rect.width * scale;
  const float height = rect.height * scale;
  return {rect.x * scale, rect.y * scale,
          width > threshold ? width : 0.0f,
          height > threshold ? height : 0.0f};
}

}  // namespace orbit
#endif
