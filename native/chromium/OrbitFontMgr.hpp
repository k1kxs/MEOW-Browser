// Copyright 2026 Orbit contributors. Independent Chromium integration.
#ifndef SKIA_EXT_ORBIT_FONT_MGR_H_
#define SKIA_EXT_ORBIT_FONT_MGR_H_

#include "third_party/skia/include/core/SkRefCnt.h"

class SkFontMgr;

namespace skia {

// Returns a font manager that exposes only the families listed in the profile
// configuration, or the original manager when no configuration is present.
// Only renderer processes apply the filter, so the application UI keeps the
// system fonts it needs.
sk_sp<SkFontMgr> MaybeWrapOrbitFontMgr(sk_sp<SkFontMgr> delegate);

// Reports whether the profile exposes this installed family. Used by Blink's
// document.fonts.check(), which otherwise treats every system family as
// available on Windows.
bool OrbitFontFamilyAllowed(const char* family_name);

}  // namespace skia

#endif  // SKIA_EXT_ORBIT_FONT_MGR_H_
