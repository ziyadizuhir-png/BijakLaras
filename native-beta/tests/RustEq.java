package my.bijaklaras.lab;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

// Same JNI class and method descriptor as RustEq.kt, on a host JVM.
public final class RustEq {
    private native boolean render(ByteBuffer pcm, int bytes, int rate, int channels,
                                 ByteBuffer state, double bass, double body, double vocal, double treble, ByteBuffer params, int count, double trim);

    public static void main(String[] args) {
        System.loadLibrary("laras");
        var eq = new RustEq();
        var pcm = ByteBuffer.allocateDirect(4096).order(ByteOrder.nativeOrder());
        var state = ByteBuffer.allocateDirect(216 * 8);
        var bank = ByteBuffer.allocateDirect(32).order(ByteOrder.nativeOrder());
        assert !eq.render(pcm,4096,48000,2,state,0,0,0,0,bank,2,0);
        pcm.putShort((short) 10000);
        assert !eq.render(pcm, 4097, 48000, 2, state, 0,0,0,0,bank,0,0);
        assert !eq.render(pcm, 4096, 48000, 2, ByteBuffer.allocateDirect(32), 0,0,0,0,bank,0,0);
        assert !eq.render(pcm, 4096, 48000, 0, state, 0,0,0,0,bank,0,0);
        assert eq.render(pcm, 4096, 48000, 2, state, 0,0,0,0,bank,0,0);
        assert pcm.getShort(0) == 1585;
        pcm.putShort(0,(short) 10000);
        assert eq.render(pcm, 4096, 48000, 2, state, 5,3,3.5,6,bank,0,0);
        for (int i=0; i<16; i++) {
            pcm.putShort(0,(short) 10000);
            assert eq.render(pcm,4096,48000,2,state,5,3,3.5,6,bank,0,0);
        }
        assert pcm.getShort(0) != 1585;
        for (int i=2; i<4096; i+=4) assert pcm.getShort(i) == 0;
        System.out.println("JNI stereo, headroom and invalid buffer checks passed");
    }
}
