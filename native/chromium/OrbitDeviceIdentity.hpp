// Copyright 2026 Orbit contributors. Independent Chromium integration.
#ifndef THIRD_PARTY_BLINK_PUBLIC_COMMON_ORBIT_DEVICE_IDENTITY_H_
#define THIRD_PARTY_BLINK_PUBLIC_COMMON_ORBIT_DEVICE_IDENTITY_H_

#include <optional>

#include "base/check.h"
#include "base/check_op.h"
#include "base/environment.h"
#include "base/json/json_reader.h"

namespace orbit_chromium {

struct DeviceIdentity {
  std::optional<unsigned> hardware_concurrency;
  std::optional<float> device_memory_gb;
};

inline DeviceIdentity ReadDeviceIdentity() {
  auto environment = base::Environment::Create();
  auto raw = environment->GetVar("ORBIT_CHROMIUM_DEVICE_IDENTITY");
  if (!raw)
    return {};
  CHECK_LE(raw->size(), 1024u);
  auto parsed = base::JSONReader::Read(*raw, base::JSON_PARSE_RFC);
  CHECK(parsed && parsed->is_dict());
  const auto& fields = parsed->GetDict();
  const auto cpu = fields.FindInt("hardwareConcurrency");
  const auto memory = fields.FindInt("deviceMemoryGb");
  CHECK_EQ(fields.size(), 2u);
  CHECK(cpu && memory);
  CHECK_GE(*cpu, 1);
  CHECK_LE(*cpu, 256);
  CHECK(*memory == 2 || *memory == 4 || *memory == 8 ||
        *memory == 16 || *memory == 32);
  return {static_cast<unsigned>(*cpu), static_cast<float>(*memory)};
}

inline const DeviceIdentity& GetDeviceIdentity() {
  static const DeviceIdentity identity = ReadDeviceIdentity();
  return identity;
}

}  // namespace orbit_chromium

#endif  // THIRD_PARTY_BLINK_PUBLIC_COMMON_ORBIT_DEVICE_IDENTITY_H_
