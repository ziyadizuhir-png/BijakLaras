#include <jni.h>
#include <stdint.h>

extern void process(int16_t *, int, int, int, double *, double, double, double, double, const double *, int, double);

// Both direct buffers belong to one Media3 processor on the playback thread.
JNIEXPORT jboolean JNICALL Java_my_bijaklaras_lab_RustEq_render(
    JNIEnv *env, jobject self, jobject pcm, jint bytes, jint rate, jint channels,
    jobject state, jdouble bass, jdouble body, jdouble vocal, jdouble treble, jobject params, jint count, jdouble trim) {
    if (channels < 1 || channels > 2 || rate < 12000 || rate > 384000 ||
        bytes <= 0 || bytes % (2 * channels) ||
        (*env)->GetDirectBufferCapacity(env, pcm) < bytes ||
        (*env)->GetDirectBufferCapacity(env, state) < (jlong)(216 * sizeof(double)) ||
        count < 0 || count > 20 || !(trim >= 0 && trim <= 300) ||
        (*env)->GetDirectBufferCapacity(env, params) < count * 32 ||
        (*env)->IsSameObject(env, params, state) || (*env)->IsSameObject(env, params, pcm) ||
        (*env)->IsSameObject(env, pcm, state)) return JNI_FALSE;
    void *p = (*env)->GetDirectBufferAddress(env, pcm);
    void *s = (*env)->GetDirectBufferAddress(env, state);
    void *b = (*env)->GetDirectBufferAddress(env, params);
    if (!b || (uintptr_t)b % 8 || !p || !s || (uintptr_t)p % 2 || (uintptr_t)s % 8) return JNI_FALSE;
    process(p, bytes / 2, rate, channels, s, bass, body, vocal, treble, b, count, trim);
    return JNI_TRUE;
}
