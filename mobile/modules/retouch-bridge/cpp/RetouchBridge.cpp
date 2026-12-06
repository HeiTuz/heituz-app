#include "RetouchBridge.hpp"
#include "RetouchDetection.hpp"

#include "JSIConverter+ArrayBuffer.hpp"
#include "JSIConverter+Promise.hpp"
#include "JSIConverter+Vector.hpp"
#include "Prototype.hpp"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstring>
#include <limits>
#include <mutex>
#include <stdexcept>
#include <utility>

namespace heituz {

namespace {

constexpr size_t kMinPacketBytes = 48;
constexpr size_t kCacheSlots = 2;
using PacketSamples = std::array<uint64_t, 11>;

struct PacketHash {
  uint64_t lo = 0;
  uint64_t hi = 0;
  bool operator==(const PacketHash&) const = default;
};

struct DetectionCacheEntry {
  const uint8_t* ptr = nullptr;
  size_t size = 0;
  bool wasOwner = false;
  std::weak_ptr<const margelo::nitro::ArrayBuffer> ownerWeak;
  PacketSamples samples{};
  PacketHash hash{};
  std::shared_ptr<const RetouchDetection> parsed;
};

uint64_t readWord64(const uint8_t* ptr) {
  uint64_t word = 0;
  std::memcpy(&word, ptr, sizeof(word));
  return word;
}

uint64_t mix64(uint64_t x) {
  x ^= x >> 30;
  x *= 0xbf58476d1ce4e5b9ULL;
  x ^= x >> 27;
  x *= 0x94d049bb133111ebULL;
  x ^= x >> 31;
  return x;
}

PacketSamples samplePacket(const uint8_t* data, size_t size) {
  const size_t last = size - sizeof(uint64_t);
  const std::array<size_t, 11> offsets = {
      0, 8, 16, 24, 32, 40, std::min<size_t>(48, last), size / 4, size / 2, size - size / 4, last,
  };
  PacketSamples out{};
  for (size_t i = 0; i < offsets.size(); ++i) {
    out[i] = readWord64(data + std::min(offsets[i], last));
  }
  return out;
}

PacketHash hashPacket(const uint8_t* data, size_t size) {
  uint64_t lo = 0x9e3779b97f4a7c15ULL ^ static_cast<uint64_t>(size);
  uint64_t hi = 0xc2b2ae3d27d4eb4fULL ^ (static_cast<uint64_t>(size) * 0x9e3779b185ebca87ULL);
  size_t offset = 0;
  for (; offset + 16 <= size; offset += 16) {
    lo = (lo ^ readWord64(data + offset)) * 0xbf58476d1ce4e5b9ULL;
    hi = (hi ^ readWord64(data + offset + 8)) * 0x94d049bb133111ebULL;
    lo ^= hi >> 29;
    hi ^= lo >> 31;
  }
  uint64_t tailLo = 0;
  uint64_t tailHi = 0;
  const size_t rem = size - offset;
  if (rem > 8) {
    tailLo = readWord64(data + offset);
    std::memcpy(&tailHi, data + offset + 8, rem - 8);
  } else if (rem > 0) {
    std::memcpy(&tailLo, data + offset, rem);
  }
  return {mix64(lo ^ tailLo), mix64(hi ^ tailHi)};
}

class DetectionCache {
public:
  std::shared_ptr<const RetouchDetection> findFast(
      const std::shared_ptr<const margelo::nitro::ArrayBuffer>& detection,
      const uint8_t* data, size_t size, const PacketSamples& samples, PacketHash hash) {
    const bool isOwner = detection->isOwner();
    std::lock_guard<std::mutex> lock(_mutex);
    for (size_t i = 0; i < _entries.size(); ++i) {
      const auto& slot = _entries[i];
      if (!slot.parsed || slot.size != size || slot.ptr != data || slot.samples != samples || !(slot.hash == hash)) {
        continue;
      }
      if (slot.wasOwner && (!isOwner || slot.ownerWeak.lock().get() != detection.get())) {
        continue;
      }
      if (i != 0) std::swap(_entries[0], _entries[i]);
      return _entries[0].parsed;
    }
    return nullptr;
  }

  std::shared_ptr<const RetouchDetection> findByHash(
      const std::shared_ptr<const margelo::nitro::ArrayBuffer>& detection,
      const uint8_t* data, size_t size, const PacketSamples& samples, PacketHash hash) {
    const bool isOwner = detection->isOwner();
    std::lock_guard<std::mutex> lock(_mutex);
    for (size_t i = 0; i < _entries.size(); ++i) {
      auto& slot = _entries[i];
      if (!slot.parsed || slot.size != size || slot.hash != hash || slot.samples != samples) {
        continue;
      }
      if (isOwner || !slot.wasOwner || slot.ownerWeak.expired()) {
        slot.ptr = data;
        slot.wasOwner = isOwner;
        slot.ownerWeak = isOwner ? std::weak_ptr<const margelo::nitro::ArrayBuffer>(detection)
                                 : std::weak_ptr<const margelo::nitro::ArrayBuffer>{};
      }
      if (i != 0) std::swap(_entries[0], _entries[i]);
      return _entries[0].parsed;
    }
    return nullptr;
  }

  std::shared_ptr<const RetouchDetection> insert(DetectionCacheEntry entry) {
    std::lock_guard<std::mutex> lock(_mutex);
    for (size_t i = 0; i < _entries.size(); ++i) {
      if (_entries[i].parsed && _entries[i].size == entry.size &&
          _entries[i].hash == entry.hash && _entries[i].samples == entry.samples) {
        if (i != 0) std::swap(_entries[0], _entries[i]);
        return _entries[0].parsed;
      }
    }
    _entries[1] = std::move(_entries[0]);
    _entries[0] = std::move(entry);
    return _entries[0].parsed;
  }

private:
  std::mutex _mutex;
  std::array<DetectionCacheEntry, kCacheSlots> _entries{};
};

DetectionCache& sharedDetectionCache() {
  static DetectionCache cache;
  return cache;
}

static_assert(alignof(std::array<float, HTR_MAP_FLOATS>) >= alignof(float));

// The map buffer this module hands out: fixed size, zero-filled, float-aligned storage,
// with an atomic single-holder flag shared by compose() and sample().
class WarpBuffer final : public margelo::nitro::ArrayBuffer {
public:
  WarpBuffer() = default;

  float* mapData() { return _map.data(); }

  bool tryAcquire() { return !_busy.exchange(true); }
  void release() { _busy.store(false); }

  uint8_t* data() override { return reinterpret_cast<uint8_t*>(_map.data()); }
  size_t size() const override { return sizeof(_map); }
  bool isOwner() const noexcept override { return true; }
  size_t getExternalMemorySize() const override { return sizeof(_map); }

private:
  std::array<float, HTR_MAP_FLOATS> _map = {};
  std::atomic<bool> _busy{false};
};

template<class Result, class Format>
std::shared_ptr<margelo::nitro::Promise<Result>> queueCompose(
    const std::string& recipe, const std::shared_ptr<margelo::nitro::ArrayBuffer>& output,
    std::shared_ptr<const RetouchDetection> detection, Format format) {
  auto buffer = std::dynamic_pointer_cast<WarpBuffer>(output);
  if (!buffer) throw std::invalid_argument("RetouchBridge.compose(): output must come from createBuffer()");
  if (!buffer->tryAcquire()) throw std::runtime_error("RetouchBridge.compose(): output is busy");
  try {
    return margelo::nitro::Promise<Result>::async([recipe, buffer, detection, format] {
      HtrWarpInfo info{};
      const int32_t code = htr_compose_warp(detection ? &detection->view : nullptr,
          reinterpret_cast<const uint8_t*>(recipe.data()), recipe.size(),
          buffer->mapData(), HTR_MAP_FLOATS, &info);
      buffer->release();
      const double status = code < 0 ? static_cast<double>(code) : static_cast<double>(info.has_map == 1u);
      return format(status, info);
    });
  } catch (...) {
    buffer->release();
    throw;
  }
}

} // namespace

RetouchBridge::RetouchBridge() : HybridObject(TAG) {}

RetouchBridge::~RetouchBridge() = default;

void RetouchBridge::loadHybridMethods() {
  HybridObject::loadHybridMethods();
  registerHybrids(this, [](margelo::nitro::Prototype& prototype) {
    prototype.registerHybridMethod<RetouchBridge>("createBuffer", &RetouchBridge::createBuffer);
    prototype.registerHybridMethod<RetouchBridge>("compose", &RetouchBridge::compose);
    prototype.registerHybridMethod<RetouchBridge>("composeDetected", &RetouchBridge::composeDetected);
    prototype.registerHybridMethod<RetouchBridge>("sample", &RetouchBridge::sample);
    prototype.registerHybridMethod<RetouchBridge>("encodePng", &RetouchBridge::encodePng);
    prototype.registerHybridMethod<RetouchBridge>("analyzeSkin", &RetouchBridge::analyzeSkin);
  });
}

std::shared_ptr<margelo::nitro::ArrayBuffer> RetouchBridge::createBuffer() {
  return std::make_shared<WarpBuffer>();
}

std::shared_ptr<margelo::nitro::Promise<double>> RetouchBridge::compose(
    const std::string& recipe, const std::shared_ptr<margelo::nitro::ArrayBuffer>& output) {
  return queueCompose<double>(recipe, output, nullptr, [](double status, const HtrWarpInfo&) { return status; });
}

std::shared_ptr<const RetouchDetection> RetouchBridge::resolveDetection(
    const std::shared_ptr<margelo::nitro::ArrayBuffer>& detection) {
  const uint8_t* const data = detection->data();
  const size_t size = detection->size();
  if (!data || size < kMinPacketBytes) {
    return std::make_shared<RetouchDetection>(std::span<const uint8_t>(data, data ? size : 0));
  }
  const PacketSamples samples = samplePacket(data, size);
  const PacketHash hash = hashPacket(data, size);
  auto& cache = sharedDetectionCache();
  if (auto cached = cache.findFast(detection, data, size, samples, hash)) {
    return cached;
  }
  if (auto cached = cache.findByHash(detection, data, size, samples, hash)) {
    return cached;
  }
  auto parsed = std::make_shared<RetouchDetection>(std::span<const uint8_t>(data, size));
  const bool isOwner = detection->isOwner();
  return cache.insert(DetectionCacheEntry{
      data, size, isOwner,
      isOwner ? std::weak_ptr<const margelo::nitro::ArrayBuffer>(detection)
              : std::weak_ptr<const margelo::nitro::ArrayBuffer>{},
      samples, hash, std::move(parsed)});
}

std::shared_ptr<margelo::nitro::Promise<std::vector<double>>> RetouchBridge::composeDetected(
    const std::string& recipe, const std::shared_ptr<margelo::nitro::ArrayBuffer>& detection,
    const std::shared_ptr<margelo::nitro::ArrayBuffer>& output) {
  if (!detection) throw std::invalid_argument("RetouchBridge.composeDetected(): detection is required");
  auto owned = resolveDetection(detection);
  return queueCompose<std::vector<double>>(recipe, output, owned, [](double status, const HtrWarpInfo& info) {
    return std::vector<double>{status, status > 0 ? info.height_scale : 1.0};
  });
}

double RetouchBridge::sample(const std::shared_ptr<margelo::nitro::ArrayBuffer>& output, double index) {
  auto buffer = std::dynamic_pointer_cast<WarpBuffer>(output);
  if (buffer == nullptr) {
    throw std::invalid_argument("RetouchBridge.sample(): output must be a buffer from createBuffer()");
  }
  if (!std::isfinite(index) || index != std::floor(index) || index < 0.0 || index >= HTR_MAP_FLOATS) {
    throw std::invalid_argument("RetouchBridge.sample(): index must be a finite integer below HTR_MAP_FLOATS");
  }
  // Nothing between acquire and release throws, so the flag is always freed.
  if (!buffer->tryAcquire()) {
    throw std::runtime_error("RetouchBridge.sample(): output is busy with compose()");
  }
  const float value = buffer->mapData()[static_cast<size_t>(index)];
  buffer->release();
  return static_cast<double>(value);
}

using margelo::nitro::ArrayBuffer;
using margelo::nitro::Promise;

std::shared_ptr<Promise<std::shared_ptr<ArrayBuffer>>> RetouchBridge::encodePng(
    const std::shared_ptr<ArrayBuffer>& rgba, double width, double height) {
  const auto valid = [](double n) {
    return n >= 1 && n <= std::numeric_limits<uint32_t>::max() && n == std::floor(n);
  };
  if (!rgba || !valid(width) || !valid(height) || rgba->size() / 4 > HTR_PNG_MAX_PIXELS ||
      rgba->size() % 4 != 0 ||
      static_cast<uint64_t>(width) * static_cast<uint64_t>(height) != rgba->size() / 4) {
    throw std::invalid_argument("invalid PNG dimensions or buffer length");
  }
  // 호출자가 비동기 저장 중 원본을 수정해도 한 시점의 화소만 인코딩한다.
  auto raw = ArrayBuffer::copy(rgba);
  return Promise<std::shared_ptr<ArrayBuffer>>::async(
      [raw, w = static_cast<uint32_t>(width), h = static_cast<uint32_t>(height)] {
    size_t size = 0;
    auto code = htr_encode_png(raw->data(), raw->size(), w, h, nullptr, 0, &size);
    if (code != HTR_OK) throw std::runtime_error(htr_error_name(code));
    auto result = ArrayBuffer::allocate(size);
    code = htr_encode_png(raw->data(), raw->size(), w, h, result->data(), result->size(), &size);
    if (code != HTR_OK) throw std::runtime_error(htr_error_name(code));
    if (size != result->size()) throw std::runtime_error("inconsistent PNG output length");
    return result;
  });
}
} // namespace heituz
