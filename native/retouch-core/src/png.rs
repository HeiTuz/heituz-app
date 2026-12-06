//! The web save-path PNG encoder (plan 8.2 V4). The installed Chrome binary's SkPngRustEncoderImpl
//! identified the web save PNG as png 0.18.1 with Rgba8, `DeflateCompression::Level(1)`, `Filter::Up`,
//! `stream_writer_with_size(4096)` and row-wise writes (scripts/retouch-golden/packSaveV4.mjs
//! measurement note, 2026-11-27); the same configuration reproduced it byte for byte. The web save
//! path also passes its pixels through the canvas color roundtrip below on the way to the encoder,
//! so the native path runs both steps in the same order.

use std::io::Write;

/// The canvas color roundtrip for one RGBA pixel (exports/v4/encoder-comparison/alpha.py, the
/// measured reproduction): putImageData premultiplies with `(rgb * alpha + 127) / 255` and Skia's
/// PNG input restores unpremul with `(pre * 255 + alpha / 2) / max(1, alpha)`, which also zeroes
/// the RGB of fully transparent pixels. The alpha channel passes through unchanged and an opaque
/// pixel is unchanged too.
fn roundtrip_pixel(pixel: &mut [u8]) {
    let alpha = pixel[3] as u32;
    let premul = |channel: u8| (channel as u32 * alpha + 127) / 255;
    let restore = |pre: u32| ((pre * 255 + alpha / 2) / alpha.max(1)) as u8;
    pixel[0] = restore(premul(pixel[0]));
    pixel[1] = restore(premul(pixel[1]));
    pixel[2] = restore(premul(pixel[2]));
}

/// The roundtrip over a whole RGBA buffer.
pub fn canvas_rgba_roundtrip(rgba: &[u8]) -> Vec<u8> {
    let mut out = rgba.to_vec();
    for pixel in out.chunks_exact_mut(4) {
        roundtrip_pixel(pixel);
    }
    out
}

/// Encodes `rgba` (`width * height * 4` straight RGBA8 bytes, checked by the caller) into the web
/// save PNG: the canvas color roundtrip one row at a time (a row scratch, no whole-image copy),
/// then the identified encoder configuration.
pub fn encode_web_save_png(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let stride = width as usize * 4;
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_deflate_compression(png::DeflateCompression::Level(1));
        encoder.set_filter(png::Filter::Up);
        let mut writer = encoder.write_header().expect("png header on checked sizes");
        {
            let mut stream = writer.stream_writer_with_size(4096).expect("png stream writer on checked sizes");
            let mut row = vec![0u8; stride];
            for input_row in rgba.chunks_exact(stride) {
                row.copy_from_slice(input_row);
                for pixel in row.chunks_exact_mut(4) {
                    roundtrip_pixel(pixel);
                }
                stream.write_all(&row).expect("png row write into memory");
            }
            stream.finish().expect("png stream finish");
        }
        writer.finish().expect("png writer finish");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Hand-computed alpha.py values: the premul rounding `(rgb * a + 127) / 255`, the restore
    /// `(pre * 255 + a / 2) / max(1, a)`, and the RGB zero of alpha 0; an opaque pixel and a
    /// mostly transparent one keep their shape.
    #[test]
    fn matches_the_measured_canvas_roundtrip_values() {
        let cases: [([u8; 4], [u8; 4]); 6] = [
            ([100, 150, 200, 0], [0, 0, 0, 0]),
            ([100, 150, 200, 1], [0, 255, 255, 1]),
            ([100, 150, 200, 2], [128, 128, 255, 2]),
            ([255, 255, 255, 128], [255, 255, 255, 128]),
            ([255, 0, 0, 64], [255, 0, 0, 64]),
            ([100, 150, 200, 255], [100, 150, 200, 255]),
        ];
        for (before, after) in cases {
            assert_eq!(canvas_rgba_roundtrip(&before), after, "roundtrip of {before:?}");
        }
    }
}
