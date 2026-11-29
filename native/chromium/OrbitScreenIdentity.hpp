// Copyright 2026 Orbit contributors. Independent Chromium integration.
#ifndef THIRD_PARTY_BLINK_RENDERER_PLATFORM_ORBIT_SCREEN_IDENTITY_H_
#define THIRD_PARTY_BLINK_RENDERER_PLATFORM_ORBIT_SCREEN_IDENTITY_H_

#include <optional>
#include <string>

#include "base/check.h"
#include "base/check_op.h"
#include "base/json/json_reader.h"
#include "base/no_destructor.h"
#include "third_party/blink/public/common/orbit_device_identity.h"

namespace orbit_chromium {

// Screen geometry and the two unmasked WebGL strings are one configuration so
// a profile cannot report a resolution that contradicts its renderer.
struct ScreenIdentity {
  int width = 0;
  int height = 0;
  int avail_width = 0;
  int avail_height = 0;
  unsigned color_depth = 0;
  std::optional<std::string> webgl_vendor;
  std::optional<std::string> webgl_renderer;
};

inline constexpr char kProfileScreenSwitch[] = "orbit-profile-screen";

// The dictionary type is deduced so this header does not depend on which
// base::Value spelling the surrounding translation unit exposes.
template <typename Dict>
inline int ReadScreenDimension(const Dict& values, const char* name, int maximum) {
  auto value = values.FindDouble(name);
  CHECK(value.has_value());
  CHECK_LE(*value, static_cast<double>(maximum));
  CHECK_GE(*value, 1.0);
  CHECK_EQ(static_cast<int>(*value), *value);
  return static_cast<int>(*value);
}

inline ScreenIdentity ReadScreenIdentity() {
  auto raw = ReadProfileSetting("ORBIT_CHROMIUM_SCREEN", kProfileScreenSwitch);
  if (!raw.has_value())
    return {};
  CHECK_LE(raw->size(), 2048u);
  auto parsed = base::JSONReader::Read(*raw, base::JSON_PARSE_RFC);
  CHECK(parsed.has_value());
  CHECK(parsed->is_dict());
  const auto& values = parsed->GetDict();
  CHECK_EQ(values.size(), 7u);
  ScreenIdentity identity;
  identity.width = ReadScreenDimension(values, "width", 16384);
  identity.height = ReadScreenDimension(values, "height", 16384);
  identity.avail_width = ReadScreenDimension(values, "availWidth", 16384);
  identity.avail_height = ReadScreenDimension(values, "availHeight", 16384);
  CHECK_LE(identity.avail_width, identity.width);
  CHECK_LE(identity.avail_height, identity.height);
  const auto depth = values.FindInt("colorDepth");
  CHECK(depth.has_value());
  CHECK(*depth == 24 || *depth == 30 || *depth == 32);
  identity.color_depth = static_cast<unsigned>(*depth);
  const auto* vendor = values.FindString("webglVendor");
  const auto* renderer = values.FindString("webglRenderer");
  CHECK(vendor);
  CHECK(renderer);
  CHECK(!vendor->empty());
  CHECK(!renderer->empty());
  CHECK_LE(vendor->size(), 256u);
  CHECK_LE(renderer->size(), 512u);
  identity.webgl_vendor = *vendor;
  identity.webgl_renderer = *renderer;
  return identity;
}

inline const ScreenIdentity& ScreenConfig() {
  // Strings live for the process lifetime; NoDestructor keeps the destructor
  // out of static teardown and avoids the exit-time destructor warning.
  static const base::NoDestructor<ScreenIdentity> identity(ReadScreenIdentity());
  return *identity;
}

inline bool HasScreenIdentity() {
  return ScreenConfig().width > 0;
}

}  // namespace orbit_chromium

#endif  // THIRD_PARTY_BLINK_RENDERER_PLATFORM_ORBIT_SCREEN_IDENTITY_H_
