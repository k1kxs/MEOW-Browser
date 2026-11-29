#include "PixelOffset.h"

#include <array>
#include <cstdlib>
#include <iostream>

static void Require(bool condition) {
  if (!condition) {
    std::cerr << "PixelOffset check failed\n";
    std::exit(1);
  }
}

int main() {
  using namespace orbit::canvas;
  // Exhaust all byte/delta pairs, including endpoint preservation and sums
  // outside the byte range. Other components and sentinels must stay intact.
  for (int delta = -128; delta <= 127; ++delta) {
    for (int value = 0; value <= 255; ++value) {
      std::array<std::uint8_t, 6> data{91, 11, 22, 33,
                                     static_cast<std::uint8_t>(value), 92};
      const auto result = ApplyPixelOffset(data.data() + 1, 4, 1, 1, 4, 3,
                                          {0, 0, 1, static_cast<std::int8_t>(delta)});
      const bool interior = value > 0 && value < 255;
      const int sum = value + delta;
      const int expected = interior && sum >= 0 && sum <= 255 ? sum : value;
      Require(result.valid && result.candidates == (interior ? 1u : 0u));
      Require(result.changed == (expected != value ? 1u : 0u));
      Require(data[4] == expected && data[0] == 91 && data[5] == 92);
      Require(data[1] == 11 && data[2] == 22 && data[3] == 33);
    }
  }

  std::array<std::uint8_t, 44> padded{};
  padded.fill(90);
  padded[7] = 0;
  padded[11] = 254;
  padded[23] = 255;
  padded[27] = 10;
  padded[39] = 20;
  const auto original = padded;
  auto result = ApplyPixelOffset(padded.data(), padded.size(), 3, 3, 16, 3,
                                 {0, 1, 2, 2});
  Require(result.valid && result.candidates == 2 && result.changed == 1);
  // 0/255 do not count. 254+2 cannot be stored but does consume the limit.
  Require(padded[11] == 254 && padded[27] == 12 && padded[39] == 20);
  for (std::size_t i = 0; i < padded.size(); ++i) {
    if (i != 27) Require(padded[i] == original[i]);
  }
  const auto after = padded;
  Require(!ApplyPixelOffset(padded.data(), 43, 3, 3, 16, 3, {0, 0, 9, 1}).valid);
  Require(!ApplyPixelOffset(padded.data(), 44, 3, 3, 11, 3, {0, 0, 9, 1}).valid);
  Require(!ApplyPixelOffset(padded.data(), 44, 3, 3, 16, 4, {0, 0, 9, 1}).valid);
  const auto maxSize = std::numeric_limits<std::size_t>::max();
  Require(!ApplyPixelOffset(padded.data(), 44, maxSize, 3, 16, 3, {0, 0, 9, 1}).valid);
  Require(!ApplyPixelOffset(padded.data(), 44, 3, maxSize, 16, 3, {0, 0, 9, 1}).valid);
  Require(!ApplyPixelOffset(nullptr, 44, 3, 3, 16, 3, {0, 0, 9, 1}).valid);
  Require(padded == after);
  Require(ApplyPixelOffset(nullptr, 0, 0, 0, 0, 3, {0, 0, 9, 1}).valid);
  result = ApplyPixelOffset(padded.data(), 44, 3, 3, 16, 3, {0, 0, 0, 1});
  Require(result.valid && result.candidates == 0 && padded == after);
  result = ApplyPixelOffset(padded.data(), 44, 3, 3, 16, 3, {3, 3, 9, 1});
  Require(result.valid && result.candidates == 0 && padded == after);
  std::cout << "Passed: 65536 byte/delta pairs, traversal, padding, limits, bounds\n";
}
