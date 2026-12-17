package com.andrewbreyen.foodinventory;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;
import android.util.Log;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * Receives barcode scans from the built-in scan engine on Android handhelds.
 * The YK927 / Athesi E55 ScanService (com.atao.hcscan) sends com.hc.scan.
 */
@CapacitorPlugin(name = "HardwareScanner")
public class HardwareScannerPlugin extends Plugin {
    private static final String TAG = "FoodInventoryScan";
    private static final String[] ACTIONS = {
        "com.hc.scan",
        "com.android.server.scannerservice.broadcast",
        "android.intent.ACTION_DECODE_DATA",
        "android.intent.action.SCANRESULT",
        "scan.rcv.message",
        "com.scanner.broadcast",
        "nlscan.action.SCANNER_RESULT"
    };

    private BroadcastReceiver receiver;

    @Override
    public void load() {
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String code = extractBarcode(intent);
                Log.i(TAG, "action=" + intent.getAction() + " barcode=" + code + " extras=" + describeExtras(intent));
                if (code == null || code.isEmpty()) return;
                JSObject data = new JSObject();
                data.put("barcode", code);
                data.put("action", intent.getAction());
                notifyListeners("scan", data);
            }
        };
        IntentFilter filter = new IntentFilter();
        for (String action : ACTIONS) filter.addAction(action);
        ContextCompat.registerReceiver(getContext(), receiver, filter, ContextCompat.RECEIVER_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        if (receiver != null) {
            try {
                getContext().unregisterReceiver(receiver);
            } catch (IllegalArgumentException ignored) {
                // The receiver was already unregistered.
            }
            receiver = null;
        }
        super.handleOnDestroy();
    }

    static String extractBarcode(Intent intent) {
        if (intent == null) return null;
        Bundle extras = intent.getExtras();
        String fallback = null;
        int stringExtras = 0;
        if (extras != null) {
            for (String key : extras.keySet()) {
                String text = asText(extras.get(key));
                if (text == null) continue;
                text = text.trim();
                if (text.isEmpty()) continue;
                stringExtras += 1;
                String lower = key.toLowerCase(Locale.ROOT);
                if (lower.equals("barcode") || lower.equals("data") || lower.equals("scandata")
                    || lower.equals("scannerdata") || lower.equals("code") || lower.equals("value")
                    || lower.equals("scan_context") || lower.equals("scan_barcode1")
                    || lower.equals("barcode_string") || lower.equals("barcodedata")
                    || lower.equals("decode_data") || lower.equals("barcode_data")) {
                    return text;
                }
                if (lower.contains("barcode") || lower.contains("scandata")
                    || lower.contains("scannerdata") || lower.contains("decode_data")) {
                    return text;
                }
                fallback = text;
            }
        }
        // One unknown extra is most likely the barcode. With several unknown
        // extras, skip the broadcast so a settings message is not taken as a scan.
        if (extras != null && stringExtras == 1 && fallback != null) return fallback;
        String data = intent.getDataString();
        return data != null && !data.trim().isEmpty() ? data.trim() : null;
    }

    private static String asText(Object value) {
        if (value instanceof String) return (String) value;
        if (value instanceof CharSequence) return value.toString();
        if (value instanceof byte[]) return new String((byte[]) value, StandardCharsets.UTF_8);
        return null;
    }

    private static String describeExtras(Intent intent) {
        Bundle extras = intent.getExtras();
        if (extras == null) return "none";
        StringBuilder builder = new StringBuilder();
        for (String key : extras.keySet()) {
            if (builder.length() > 0) builder.append(", ");
            builder.append(key).append("=").append(extras.get(key));
        }
        return builder.toString();
    }
}
