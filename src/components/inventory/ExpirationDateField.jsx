import { formatExpirationInput } from '../../expiration.js';

export function ExpirationDateField({ value, onChange, autoFocus, required = true, label = 'Expiration date', hint = true, action }) {
  function update(event) {
    const input = event.currentTarget;
    const typed = input.value;
    const formatted = formatExpirationInput(typed);
    const cursor = input.selectionStart;
    onChange(formatted);
    if (formatted === typed || cursor === null || cursor === typed.length) return;

    const digitsBefore = typed.slice(0, cursor).replace(/\D/g, '').length;
    const digitPositions = Array.from(formatted.matchAll(/\d/g), digit => digit.index + 1);
    const position = digitsBefore ? digitPositions[digitsBefore - 1] ?? formatted.length : 0;
    requestAnimationFrame(() => {
      if (document.activeElement === input && input.value === formatted) input.setSelectionRange(position, position);
    });
  }
  const input = <input type="text" inputMode="numeric" autoComplete="off" required={required} autoFocus={autoFocus} placeholder="MM/DD/YY"
    value={value} onChange={update} />;
  return <label>{label}
    {action ? <div className="field-with-action">{input}{action}</div> : input}
    {hint && <small className="lookup-note">MM/DD/YY or six digits</small>}
  </label>;
}
