// A short sound and a short vibration tell the user that a scan worked when the
// phone is in a pocket. Both are best effort: a blocked audio context or a
// device without a vibration motor just stays silent.
let audio;

function tone(frequency, duration, type = 'sine') {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    // A soft level, so a scan in a quiet kitchen is not loud.
    gain.gain.setValueAtTime(0.07, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + duration);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + duration);
  } catch { /* No sound on this device. */ }
}

export function scanFeedback(ok = true) {
  if (ok) {
    tone(880, 0.09);
    navigator.vibrate?.(30);
  } else {
    tone(300, 0.22, 'square');
    navigator.vibrate?.([40, 60, 40]);
  }
}
