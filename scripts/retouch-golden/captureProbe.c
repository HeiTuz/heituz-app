/* C1 골든에서 실제 C ABI를 호출한다. 표본 한 개의 Y 평면을 stdin으로 받는다. */
#include "heituz_retouch.h"
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
    if (argc != 8 || htr_abi_version() != HTR_ABI_VERSION) return 2;
    uint32_t args[7];
    for (size_t i = 0; i < 7; ++i) {
        char *end;
        unsigned long n = strtoul(argv[i + 1], &end, 10);
        if (end == argv[i + 1] || *end || n > UINT32_MAX) return 2;
        args[i] = (uint32_t)n;
    }
    uint8_t frame[16384];
    size_t len = fread(frame, 1, sizeof frame, stdin);
    if (ferror(stdin) || fgetc(stdin) != EOF) return 2;
    HtrFrameQuality out;
    int rc = htr_frame_quality(frame, len, args[0], args[1], args[2],
                               args[3], args[4], args[5], args[6], &out);
    if (rc != HTR_OK) return 1;
    printf("%.17g %.17g\n", out.mean_y, out.laplacian_variance);
    return 0;
}
