#include "RetouchBridge.hpp"
#include "RetouchDetection.hpp"
#include <cmath>
#include <limits>

namespace heituz {
using margelo::nitro::ArrayBuffer;
using margelo::nitro::Promise;

namespace {
uint32_t whole(double value) {
  if (!std::isfinite(value) || value < 0 || value != std::floor(value) ||
      value > std::numeric_limits<uint32_t>::max()) {
    throw std::invalid_argument("invalid skin analysis integer");
  }
  return static_cast<uint32_t>(value);
}

std::shared_ptr<ArrayBuffer> computeSkin(const HtrDetection& detection,
    const std::shared_ptr<ArrayBuffer>& raw, uint32_t width, uint32_t height, uint32_t selected, bool all) {
  constexpr size_t headerBytes = 6 * sizeof(double);
  const size_t maskBytes = raw->size() * 3;
  auto packet = ArrayBuffer::allocate(headerBytes + maskBytes);
  HtrSkinInfo info{};
  const auto code = htr_build_skin_base(&detection, raw->data(), raw->size(), width, height,
      selected, all ? 1 : 0, packet->data() + headerBytes, maskBytes, &info);
  if (code != HTR_OK) throw std::runtime_error(htr_error_name(code));
  const double values[] = {info.mean[0], info.mean[1], info.mean[2], info.circle_ratio,
                           info.face_width, info.mouth_open};
  std::memcpy(packet->data(), values, headerBytes);
  return packet;
}
} // namespace

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>> RetouchBridge::analyzeSkin(
    const std::shared_ptr<ArrayBuffer>& detection, const std::shared_ptr<ArrayBuffer>& rgba,
    double width, double height, double selected, bool all) {
  const auto w = whole(width), h = whole(height), face = whole(selected);
  const uint64_t cells = uint64_t(w) * h;
  if (!detection || !rgba || !cells || cells > HTR_MAX_GRID_CELLS || rgba->size() != cells * 4) {
    throw std::invalid_argument("invalid skin analysis input buffers");
  }
  // JS에서 넘긴 버퍼는 호출 시점에만 읽는다. 계산 동안 호출자가 원본을 바꿀 수 있다.
  auto owned = resolveDetection(detection);
  auto raw = ArrayBuffer::copy(rgba);
  return Promise<std::shared_ptr<ArrayBuffer>>::async([owned, raw, w, h, face, all] {
    return computeSkin(owned->view, raw, w, h, face, all);
  });
}
} // namespace heituz
