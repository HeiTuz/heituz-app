#pragma once

#include "heituz_retouch.h"
#include <array>
#include <bit>
#include <cstring>
#include <span>
#include <stdexcept>
#include <vector>

namespace heituz {

// D1의 검출 파일을 C ABI에 전달한다. 숫자 배열은 원래 정렬을 보장하는 저장소에 둔다.
// view가 멤버를 가리키므로 소유 객체의 이동·복사는 허용하지 않는다.
class RetouchDetection final {
public:
  explicit RetouchDetection(std::span<const uint8_t> input) : bytes(input) {
    static_assert(std::endian::native == std::endian::little);
    const auto signature = take(4);
    if (std::memcmp(signature.data(), "HTRD", 4) || word() != 1) invalid();
    view.original_w = word(); view.original_h = word();
    view.input_w = word(); view.input_h = word(); view.kinds = word();
    view.face_count = word(); view.pose_count = word();
    view.mask_w = word(); view.mask_h = word(); view.crop_count = word();
    view.face_points = HTR_FACE_POINTS; view.pose_points = HTR_POSE_POINTS;
    if (view.face_count > HTR_MAX_FACES || view.pose_count > HTR_MAX_POSES ||
        view.crop_count > HTR_MAX_FACES) invalid();
    view.faces = readArray(faces, size_t(view.face_count) * HTR_FACE_POINTS * 2);
    view.poses = readArray(poses, size_t(view.pose_count) * HTR_POSE_POINTS * 3);
    view.mask = readArray(globalMask, maskCount(view.mask_w, view.mask_h));
    for (size_t i = 0; i < view.crop_count; ++i) readCrop(i);
    view.crops = view.crop_count ? crops.data() : nullptr;
    if (!bytes.empty()) invalid();
  }

  RetouchDetection(const RetouchDetection&) = delete;
  RetouchDetection& operator=(const RetouchDetection&) = delete;
  HtrDetection view{};

private:
  [[noreturn]] static void invalid() { throw std::invalid_argument("invalid HTRD detection"); }
  std::span<const uint8_t> take(size_t length) {
    if (length > bytes.size()) invalid();
    auto part = bytes.first(length);
    bytes = bytes.subspan(length);
    return part;
  }
  template<typename T> T scalar() {
    T value;
    std::memcpy(&value, take(sizeof(T)).data(), sizeof(T));
    return value;
  }
  uint32_t word() { return scalar<uint32_t>(); }
  static size_t maskCount(uint32_t width, uint32_t height) {
    if (width > 4096 || height > 4096) invalid();
    return size_t(width) * height * 6;
  }
  template<typename T> const T* readArray(std::vector<T>& storage, size_t count) {
    if (!count) return nullptr;
    const auto part = take(count * sizeof(T));
    storage.resize(count);
    std::memcpy(storage.data(), part.data(), part.size());
    return storage.data();
  }
  void readCrop(size_t i) {
    auto& crop = crops[i];
    crop.face_index = word();
    crop.left = scalar<float>(); crop.top = scalar<float>();
    crop.width = scalar<float>(); crop.height = scalar<float>();
    crop.mask_w = word(); crop.mask_h = word(); crop.reserved = word();
    crop.mask = readArray(cropMasks[i], maskCount(crop.mask_w, crop.mask_h));
  }
  std::span<const uint8_t> bytes;
  std::vector<double> faces, poses;
  std::vector<float> globalMask;
  std::array<HtrFaceCrop, HTR_MAX_FACES> crops{};
  std::array<std::vector<float>, HTR_MAX_FACES> cropMasks;
};

} // namespace heituz
