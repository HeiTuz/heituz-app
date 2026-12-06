// Hand-written Nitro HybridObject over the HeiTuz retouch core C ABI (M1 B1).
// The build must put native/retouch-core/include on the header search path for "heituz_retouch.h".

#pragma once

#include "ArrayBuffer.hpp"
#include "HybridObject.hpp"
#include "Promise.hpp"
#include "heituz_retouch.h"

#include <memory>
#include <string>
#include <vector>

namespace heituz {

class RetouchDetection;

/**
 * JS contract: create the map buffer once with createBuffer() and reuse it. While a compose()
 * on a buffer is pending, JS must not read or write that buffer's memory (sample() included) --
 * touch it again only after the returned promise settles.
 *
 * compose() and sample() only accept ArrayBuffers produced by createBuffer(): they are
 * WarpBuffers, so the dynamic cast verifies provenance, the fixed map size and float alignment
 * in one step. A WarpBuffer is native-owned, keeping its storage alive on any thread -- the
 * recorded boundary for JSArrayBuffer (data() only on the JS thread) never applies. The buffer's
 * atomic busy flag gives compose() and sample() one-holder-at-a-time exclusion, so there is no
 * checker-then-actor race between reading a value and running the core.
 */
class RetouchBridge : public margelo::nitro::HybridObject {
public:
  RetouchBridge();
  ~RetouchBridge() override;

  void loadHybridMethods() override;

  /**
   * Allocates the native-owned output map buffer (HTR_MAP_FLOATS floats = 1 MiB), zero-filled.
   * JS keeps and reuses this object across compose() calls.
   */
  std::shared_ptr<margelo::nitro::ArrayBuffer> createBuffer();

  /**
   * Runs htr_compose_warp on a background thread, writing the map directly into the buffer.
   * Resolves with 1 (success, has_map=1), 0 (success, no map) or a negative HTR_ERR_* code.
   * Throws if output is not a createBuffer() product or is busy with compose()/sample().
   */
  std::shared_ptr<margelo::nitro::Promise<double>> compose(const std::string& recipe,
                                                           const std::shared_ptr<margelo::nitro::ArrayBuffer>& output);

  // Applies the same core to real face, pose and mask data. Returns [status, heightScale].
  std::shared_ptr<margelo::nitro::Promise<std::vector<double>>> composeDetected(
    const std::string& recipe, const std::shared_ptr<margelo::nitro::ArrayBuffer>& detection,
    const std::shared_ptr<margelo::nitro::ArrayBuffer>& output);

  /**
   * Reads the f32 value at index from output. JS writing a value and reading it back here
   * proves that JS and native share one buffer (no copy in either direction).
   * Throws if output is not a createBuffer() product or is busy with compose().
   */
  double sample(const std::shared_ptr<margelo::nitro::ArrayBuffer>& output, double index);

  std::shared_ptr<margelo::nitro::Promise<std::shared_ptr<margelo::nitro::ArrayBuffer>>> analyzeSkin(
    const std::shared_ptr<margelo::nitro::ArrayBuffer>& detection,
    const std::shared_ptr<margelo::nitro::ArrayBuffer>& rgba,
    double width, double height, double selected, bool all);

  std::shared_ptr<margelo::nitro::Promise<std::shared_ptr<margelo::nitro::ArrayBuffer>>> encodePng(
    const std::shared_ptr<margelo::nitro::ArrayBuffer>& rgba, double width, double height);

private:
  static std::shared_ptr<const RetouchDetection> resolveDetection(
    const std::shared_ptr<margelo::nitro::ArrayBuffer>& detection);

  static constexpr auto TAG = "RetouchBridge";
};

} // namespace heituz
