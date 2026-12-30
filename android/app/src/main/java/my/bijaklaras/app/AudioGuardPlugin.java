package my.bijaklaras.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.util.List;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Lightweight official Android AudioManager guard for Bijak Laras:
 *  - ACTION_AUDIO_BECOMING_NOISY -> immediate sweep/playback stop on DAC/jack unplug
 *  - AudioDeviceCallback -> real-time output route detection (USB DAC / Wired / BT / Speaker)
 *  - AudioFocusRequest -> pause sweep/music gracefully on incoming calls or competing media
 *
 * Uses strictly documented Android SDK APIs (zero private HAL hacks).
 */
@CapacitorPlugin(name = "AudioGuard")
public class AudioGuardPlugin extends Plugin {
    private AudioManager audioManager;
    private BroadcastReceiver noisyReceiver;
    private AudioDeviceCallback deviceCallback;
    private AudioFocusRequest focusRequest;
    private AudioManager.OnAudioFocusChangeListener focusChangeListener;
    private boolean noisyRegistered = false;
    private boolean deviceCallbackRegistered = false;

    @Override
    public void load() {
        Context context = getContext();
        if (context == null) return;

        audioManager = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
        if (audioManager == null) return;

        registerNoisyReceiver(context);
        registerDeviceCallback();
    }

    private void registerNoisyReceiver(Context context) {
        if (noisyRegistered) return;
        noisyReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                if (intent != null && AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(intent.getAction())) {
                    JSObject payload = new JSObject();
                    payload.put("reason", "becoming_noisy");
                    notifyListeners("audioBecomingNoisy", payload);
                    emitCurrentRoute();
                }
            }
        };
        IntentFilter filter = new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
        ContextCompat.registerReceiver(context, noisyReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        noisyRegistered = true;
    }

    private void registerDeviceCallback() {
        if (deviceCallbackRegistered || audioManager == null) return;
        deviceCallback = new AudioDeviceCallback() {
            @Override
            public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                emitCurrentRoute();
            }

            @Override
            public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                emitCurrentRoute();
            }
        };
        audioManager.registerAudioDeviceCallback(deviceCallback, new Handler(Looper.getMainLooper()));
        deviceCallbackRegistered = true;
    }

    private void initFocusListener(final int requestId) {
        focusChangeListener = focusChange -> {
            Log.d("AudioGuard", "id=" + requestId + " change=" + focusChange);
            JSObject change = new JSObject();
            change.put("requestId", requestId);
            change.put("focusChange", focusChange);
            notifyListeners("audioFocusChanged", change);
            if (focusChange == AudioManager.AUDIOFOCUS_LOSS
                    || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                JSObject payload = new JSObject();
                payload.put("requestId", requestId);
                payload.put("focusChange", focusChange);
                payload.put("permanent", focusChange == AudioManager.AUDIOFOCUS_LOSS);
                notifyListeners("audioFocusLost", payload);
            }
        };
    }

    private JSObject buildRoutePayload() {
        JSObject out = new JSObject();
        out.put("sdk", Build.VERSION.SDK_INT);
        if (audioManager == null) {
            out.put("route", "unknown");
            out.put("label", "Audio");
            out.put("isSpeaker", false);
            out.put("isBluetooth", false);
            return out;
        }

        AudioDeviceInfo[] outputs = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            AudioAttributes mediaAttrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build();
            List<AudioDeviceInfo> activeOutputs = audioManager.getAudioDevicesForAttributes(mediaAttrs);
            if (activeOutputs != null && !activeOutputs.isEmpty()) {
                outputs = activeOutputs.toArray(new AudioDeviceInfo[0]);
            }
        }
        if (outputs == null) {
            outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
        }
        AudioDeviceInfo usb = null;
        AudioDeviceInfo wired = null;
        AudioDeviceInfo bluetooth = null;
        AudioDeviceInfo speaker = null;

        for (AudioDeviceInfo dev : outputs) {
            int type = dev.getType();
            if (type == AudioDeviceInfo.TYPE_USB_DEVICE
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                        && type == AudioDeviceInfo.TYPE_USB_HEADSET)) {
                if (usb == null) usb = dev;
            } else if (type == AudioDeviceInfo.TYPE_WIRED_HEADSET
                    || type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES) {
                if (wired == null) wired = dev;
            } else if (type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                    || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                        && type == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                if (bluetooth == null) bluetooth = dev;
            } else if (type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {
                if (speaker == null) speaker = dev;
            }
        }

        if (usb != null) {
            CharSequence prod = usb.getProductName();
            String label = (prod != null && prod.length() > 0) ? prod.toString().trim() : "USB DAC";
            out.put("route", "usb");
            out.put("label", label);
            out.put("isSpeaker", false);
            out.put("isBluetooth", false);
        } else if (wired != null) {
            out.put("route", "wired");
            out.put("label", "3.5mm Wired");
            out.put("isSpeaker", false);
            out.put("isBluetooth", false);
        } else if (bluetooth != null) {
            CharSequence prod = bluetooth.getProductName();
            String label = (prod != null && prod.length() > 0) ? prod.toString().trim() : "Bluetooth";
            out.put("route", "bluetooth");
            out.put("label", label);
            out.put("isSpeaker", false);
            out.put("isBluetooth", true);
        } else if (speaker != null) {
            out.put("route", "speaker");
            out.put("label", "Speaker");
            out.put("isSpeaker", true);
            out.put("isBluetooth", false);
        } else {
            out.put("route", "unknown");
            out.put("label", "Audio");
            out.put("isSpeaker", false);
            out.put("isBluetooth", false);
        }

        return out;
    }

    private void emitCurrentRoute() {
        notifyListeners("audioRouteChanged", buildRoutePayload());
    }

    @PluginMethod
    public void getAudioRoute(PluginCall call) {
        call.resolve(buildRoutePayload());
    }

    @PluginMethod
    public void requestAudioFocus(PluginCall call) {
        JSObject result = new JSObject();
        if (audioManager == null) {
            result.put("granted", false);
            call.resolve(result);
            return;
        }

        // Release any previous request before replacing the listener reference.
        releaseFocusRequest();
        final int requestId = call.getInt("requestId", 0);
        initFocusListener(requestId);
        int status;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener(focusChangeListener)
                    .build();
            status = audioManager.requestAudioFocus(focusRequest);
        } else {
            //noinspection deprecation
            status = audioManager.requestAudioFocus(
                    focusChangeListener,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN
            );
        }

        Log.d("AudioGuard", "id=" + requestId + " request=" + status);
        result.put("status", status);
        if (status != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) releaseFocusRequest();
        result.put("granted", status == AudioManager.AUDIOFOCUS_REQUEST_GRANTED);
        call.resolve(result);
    }

    @PluginMethod
    public void abandonAudioFocus(PluginCall call) {
        Log.d("AudioGuard", "abandon");
        releaseFocusRequest();
        call.resolve();
    }

    private void releaseFocusRequest() {
        if (audioManager != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (focusRequest != null) audioManager.abandonAudioFocusRequest(focusRequest);
            } else if (focusChangeListener != null) {
                //noinspection deprecation
                audioManager.abandonAudioFocus(focusChangeListener);
            }
        }
        focusRequest = null;
        focusChangeListener = null;
    }

    @Override
    protected void handleOnDestroy() {
        Context context = getContext();
        if (noisyRegistered && context != null && noisyReceiver != null) {
            try {
                context.unregisterReceiver(noisyReceiver);
            } catch (IllegalArgumentException ignored) {
                // Already unregistered
            }
            noisyRegistered = false;
        }
        if (deviceCallbackRegistered && audioManager != null && deviceCallback != null) {
            audioManager.unregisterAudioDeviceCallback(deviceCallback);
            deviceCallbackRegistered = false;
        }
        releaseFocusRequest();
        super.handleOnDestroy();
    }
}
