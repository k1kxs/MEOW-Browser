// Copyright 2026 Orbit contributors. Independent Chromium integration.
#include "skia/ext/orbit_font_mgr.h"

#include <algorithm>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#include "base/check.h"
#include "base/command_line.h"
#include "base/environment.h"
#include "base/json/json_reader.h"
#include "base/logging.h"
#include "base/no_destructor.h"
#include "base/synchronization/lock.h"
#include "third_party/skia/include/core/SkData.h"
#include "third_party/skia/include/core/SkFontArguments.h"
#include "third_party/skia/include/core/SkFontMgr.h"
#include "third_party/skia/include/core/SkFontStyle.h"
#include "third_party/skia/include/core/SkStream.h"
#include "third_party/skia/include/core/SkString.h"
#include "third_party/skia/include/core/SkTypeface.h"

namespace skia {

namespace {

constexpr char kFontsSwitch[] = "orbit-profile-fonts";
constexpr size_t kMaxFamilies = 256;
constexpr size_t kMaxFamilyLength = 96;
constexpr size_t kMaxConfigBytes = 16384;

// Blink maps the CSS generic families to concrete platform families before the
// font manager is asked, so hiding those targets would change how every page
// using monospace/serif/sans-serif renders. They always pass through.
constexpr const char* kGenericTargets[] = {
    "consolas",
    "courier new",
    "times new roman",
    "segoe ui",
    "segoe ui variable",
    "seguiemj",
    "segoe ui emoji",
    "segoe ui symbol",
    "segoe ui historic",
    "microsoft sans serif",
};

std::string LowerAscii(std::string value) {
  for (char& character : value) {
    if (character >= 'A' && character <= 'Z') {
      character = static_cast<char>(character - 'A' + 'a');
    }
  }
  return value;
}

void Diagnostic(const std::string& message) {
  static const bool enabled = [] {
    auto environment = base::Environment::Create();
    return environment->HasVar("ORBIT_FONTMGR_DEBUG");
  }();
  if (enabled) {
    LOG(ERROR) << "ORBIT-FONTMGR " << message;
  }
}

// The profile's allowed families, read from the switch the browser process puts
// on the renderer command line. Resolution is lazy because the command line can
// still be uninitialized when the platform font manager is created.
class FontConfigHolder {
 public:
  bool Active() {
    base::AutoLock lock(lock_);
    Resolve();
    return resolved_ && !families_.empty();
  }

  bool IsAllowed(const std::string& key) {
    base::AutoLock lock(lock_);
    return std::find(families_.begin(), families_.end(), key) != families_.end();
  }

  void SetInstalled(std::vector<std::string> installed) {
    base::AutoLock lock(lock_);
    installed_ = std::move(installed);
  }

  bool Installed(const std::string& key) {
    base::AutoLock lock(lock_);
    return std::find(installed_.begin(), installed_.end(), key) != installed_.end();
  }

 private:
  void Resolve() {
    if (resolved_) {
      return;
    }
    if (!base::CommandLine::InitializedForCurrentProcess()) {
      return;
    }
    const auto* command_line = base::CommandLine::ForCurrentProcess();
    if (!command_line->HasSwitch(kFontsSwitch)) {
      resolved_ = true;
      return;
    }
    const std::string raw = command_line->GetSwitchValueASCII(kFontsSwitch);
    resolved_ = true;
    Diagnostic("switch size=" + std::to_string(raw.size()));
    if (raw.empty() || raw.size() > kMaxConfigBytes) {
      return;
    }
    auto parsed = base::JSONReader::Read(raw, base::JSON_PARSE_RFC);
    if (!parsed || !parsed->is_list()) {
      return;
    }
    const auto& list = parsed->GetList();
    if (list.empty() || list.size() > kMaxFamilies) {
      return;
    }
    std::vector<std::string> families;
    families.reserve(list.size());
    for (const auto& entry : list) {
      if (!entry.is_string()) {
        return;
      }
      const std::string& value = entry.GetString();
      if (value.empty() || value.size() > kMaxFamilyLength) {
        return;
      }
      families.push_back(LowerAscii(value));
    }
    families_ = std::move(families);
    Diagnostic("allowed families=" + std::to_string(families_.size()));
  }

  base::Lock lock_;
  bool resolved_ = false;
  std::vector<std::string> families_;
  std::vector<std::string> installed_;
};

FontConfigHolder& Config() {
  static base::NoDestructor<FontConfigHolder> config;
  return *config;
}

class OrbitFontMgr : public SkFontMgr {
 public:
  explicit OrbitFontMgr(sk_sp<SkFontMgr> delegate) : delegate_(std::move(delegate)) {
    CHECK(delegate_);
    const int count = delegate_->countFamilies();
    std::vector<std::string> installed;
    installed.reserve(static_cast<size_t>(count));
    for (int index = 0; index < count; ++index) {
      SkString name;
      delegate_->getFamilyName(index, &name);
      if (name.size() > 0) {
        installed.push_back(LowerAscii(name.c_str()));
      }
    }
    Config().SetInstalled(std::move(installed));
  }

  OrbitFontMgr(const OrbitFontMgr&) = delete;
  OrbitFontMgr& operator=(const OrbitFontMgr&) = delete;

 protected:
  int onCountFamilies() const override { return delegate_->countFamilies(); }

  void onGetFamilyName(int index, SkString* family_name) const override {
    delegate_->getFamilyName(index, family_name);
  }

  sk_sp<SkFontStyleSet> onCreateStyleSet(int index) const override {
    return delegate_->createStyleSet(index);
  }

  sk_sp<SkFontStyleSet> onMatchFamily(const char family_name[]) const override {
    if (!Allowed(family_name)) {
      return nullptr;
    }
    return delegate_->matchFamily(family_name);
  }

  sk_sp<SkTypeface> onMatchFamilyStyle(const char family_name[],
                                       const SkFontStyle& style) const override {
    if (!Allowed(family_name)) {
      Diagnostic(std::string("denied ") + (family_name ? family_name : ""));
      return nullptr;
    }
    return delegate_->matchFamilyStyle(family_name, style);
  }

  sk_sp<SkTypeface> onMatchFamilyStyleCharacter(const char family_name[],
                                                const SkFontStyle& style,
                                                const char* bcp47[],
                                                int bcp47_count,
                                                SkUnichar character) const override {
    // Character fallback keeps working so glyph coverage stays consistent with
    // the families the profile exposes through family matching.
    return delegate_->matchFamilyStyleCharacter(family_name, style, bcp47,
                                                bcp47_count, character);
  }

  sk_sp<SkTypeface> onMakeFromData(sk_sp<SkData> data, int ttc_index) const override {
    return delegate_->makeFromData(std::move(data), ttc_index);
  }

  sk_sp<SkTypeface> onMakeFromStreamIndex(std::unique_ptr<SkStreamAsset> stream,
                                          int ttc_index) const override {
    return delegate_->makeFromStream(std::move(stream), ttc_index);
  }

  sk_sp<SkTypeface> onMakeFromStreamArgs(std::unique_ptr<SkStreamAsset> stream,
                                         const SkFontArguments& args) const override {
    return delegate_->makeFromStream(std::move(stream), args);
  }

  sk_sp<SkTypeface> onMakeFromFile(const char path[], int ttc_index) const override {
    return delegate_->makeFromFile(path, ttc_index);
  }

  sk_sp<SkTypeface> onLegacyMakeTypeface(const char family_name[],
                                         SkFontStyle style) const override {
    if (!Allowed(family_name)) {
      return nullptr;
    }
    return delegate_->legacyMakeTypeface(family_name, style);
  }

 private:
  // Only families the platform actually installs can be hidden. Generic CSS
  // families, platform aliases and unknown names are forwarded to the delegate
  // so the fallback chain keeps behaving like a stock browser.
  bool Allowed(const char* family_name) const {
    if (!family_name || !*family_name) {
      return true;
    }
    const std::string key = LowerAscii(family_name);
    for (const char* generic : kGenericTargets) {
      if (key == generic) {
        return true;
      }
    }
    auto& config = Config();
    if (!config.Active()) {
      return true;
    }
    if (!config.Installed(key)) {
      return true;
    }
    return config.IsAllowed(key);
  }

  sk_sp<SkFontMgr> delegate_;
};

}  // namespace

sk_sp<SkFontMgr> MaybeWrapOrbitFontMgr(sk_sp<SkFontMgr> delegate) {
  if (!delegate) {
    return delegate;
  }
  return sk_make_sp<OrbitFontMgr>(std::move(delegate));
}

bool OrbitFontFamilyAllowed(const char* family_name) {
  if (!family_name || !*family_name) {
    return true;
  }
  const std::string key = LowerAscii(family_name);
  for (const char* generic : kGenericTargets) {
    if (key == generic) {
      return true;
    }
  }
  auto& config = Config();
  if (!config.Active()) {
    return true;
  }
  if (!config.Installed(key)) {
    return true;
  }
  return config.IsAllowed(key);
}

}  // namespace skia
