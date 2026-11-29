#include "NumericTransforms.h"
#include <array>
#include <cmath>
#include <cstdlib>
#include <iostream>
#include <limits>

static void Require(bool condition) {
  if (!condition) { std::cerr << "Numeric transform check failed\n"; std::exit(1); }
}

int main() {
  using namespace orbit;
  static_assert(sizeof(float) == 4 && sizeof(double) == 8);
  static_assert(std::numeric_limits<float>::is_iec559 && std::numeric_limits<double>::is_iec559);
  // Exercise a view that begins one byte into a buffer, including both guards.
  std::array<std::uint8_t, 10> storage{};
  storage[0] = 17; storage[9] = 23;
  const float one = 1.5f, two = -2.0f;
  std::memcpy(storage.data()+1, &one, 4); std::memcpy(storage.data()+5, &two, 4);
  Require(ScaleFloatElements(storage.data()+1, 8, FloatElement::Float32, 1.25));
  float result;
  std::memcpy(&result, storage.data()+1, 4); Require(result == 1.875f);
  std::memcpy(&result, storage.data()+5, 4); Require(result == -2.5f);
  Require(storage[0] == 17 && storage[9] == 23);
  auto snapshot = storage;
  Require(!ScaleFloatElements(storage.data()+1, 7, FloatElement::Float32, 2));
  Require(!ScaleFloatElements(storage.data()+1, 8, static_cast<FloatElement>(99), 2));
  Require(storage == snapshot);
  Require(!ScaleFloatElements(nullptr, 8, FloatElement::Float64, 2));
  Require(ScaleFloatElements(nullptr, 0, FloatElement::Float64, 2));
  double precise[] = {1.0, -0.0, std::numeric_limits<double>::infinity()};
  Require(ScaleFloatElements(precise, sizeof(precise), FloatElement::Float64, 1.0000000000000002));
  Require(precise[0] == 1.0000000000000002 && std::signbit(precise[1]) && std::isinf(precise[2]));
  auto rect = ScaleRectangle({-2, 3, 0x1p-20f, 0x1p-19f}, 1);
  Require(rect.x == -2 && rect.y == 3 && rect.width == 0 && rect.height == 0x1p-19f);
  rect = ScaleRectangle({-2, 3, 2, 4}, -2);
  Require(rect.x == 4 && rect.y == -6 && rect.width == 0 && rect.height == 0);
  rect = ScaleRectangle({1, 2, 3, 4}, std::numeric_limits<double>::quiet_NaN());
  Require(std::isnan(rect.x) && std::isnan(rect.y) && rect.width == 0 && rect.height == 0);
  std::cout << "Passed: Float32/64 precision, unaligned views, guards, rejected inputs, signed zero, rectangle threshold and NaN\n";
}
