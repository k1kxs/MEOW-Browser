// Copyright 2026 Orbit contributors. Independent Chromium integration.
#ifndef ORBIT_CHROMIUM_CANVAS_HPP
#define ORBIT_CHROMIUM_CANVAS_HPP

#include "cc/paint/paint_image.h"
#include "third_party/blink/renderer/platform/orbit_identity.h"
#include "third_party/blink/renderer/platform/orbit_pixel_offset.h"
#include "third_party/skia/include/core/SkBitmap.h"
#include "third_party/skia/include/core/SkImage.h"

namespace orbit_chromium {

// Own the entire readback before clipping or encoding. This never writes to
// the live drawing surface. Unsupported non-8-bit sources fail explicitly.
template <typename Reader>
inline sk_sp<SkImage> CopyCanvasImage(const SkImageInfo& source_info,
                                     Reader read_pixels) {
  if (source_info.isEmpty() || source_info.bytesPerPixel() != 4)
    return nullptr;
  const SkImageInfo info = source_info.makeColorType(kRGBA_8888_SkColorType)
                              .makeAlphaType(kUnpremul_SkAlphaType);
  SkBitmap bitmap;
  if (!bitmap.tryAllocPixels(info) || !read_pixels(bitmap.pixmap()))
    return nullptr;
  const auto& config = Config();
  const auto result = orbit::canvas::ApplyPixelOffset(
      static_cast<uint8_t*>(bitmap.getPixels()), bitmap.computeByteSize(),
      bitmap.width(), bitmap.height(), bitmap.rowBytes(), 3,
      {config.canvas_row, config.canvas_column, config.canvas_candidates,
       config.canvas_delta});
  if (!result.valid)
    return nullptr;
  bitmap.setImmutable();
  return bitmap.asImage();
}

inline sk_sp<SkImage> CopyCanvasImage(const cc::PaintImage& image) {
  if (!image || image.IsPaintWorklet())
    return nullptr;
  return CopyCanvasImage(image.GetSkImageInfo(), [&image](const SkPixmap& pixels) {
    return image.readPixels(pixels.info(), pixels.writable_addr(),
                            pixels.rowBytes(), 0, 0);
  });
}

inline sk_sp<SkImage> CopyCanvasImage(const sk_sp<SkImage>& image) {
  if (!image)
    return nullptr;
  return CopyCanvasImage(image->imageInfo(), [&image](const SkPixmap& pixels) {
    return image->readPixels(pixels, 0, 0);
  });
}

}  // namespace orbit_chromium
#endif
