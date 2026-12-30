#include <jni.h>
#include <stdint.h>

extern void process(int16_t *, int, int, int, double *, double, double, double, double);

// Both direct buffers belong to one Media3 processor on the playback thread.
JNIEXPORT jboolean JNICALL Java_my_bijaklaras_lab_RustEq_render(
    JNIEnv *env, jobject self, jobject pcm, jint bytes, jint rate, jint channels,
    jobject state, jdouble bass, jdouble body, jdouble vocal, jdouble treble) {
    if (channels < 1 || channels > 2 || rate < 12000 || rate > 384000 ||
        bytes <= 0 || bytes % (2 * channels) ||
        (*env)->GetDirectBufferCapacity(env, pcm) < bytes ||
        (*env)->GetDirectBufferCapacity(env, state) < (jlong)(36 * sizeof(double)) ||
        (*env)->IsSameObject(env, pcm, state)) return JNI_FALSE;
    void *p = (*env)->GetDirectBufferAddress(env, pcm);
    void *s = (*env)->GetDirectBufferAddress(env, state);
    if (!p || !s || (uintptr_t)p % 2 || (uintptr_t)s % 8) return JNI_FALSE;
    process(p, bytes / 2, rate, channels, s, bass, body, vocal, treble);
    return JNI_TRUE;
}
