import { useState } from 'react';
import { updatePassword } from 'aws-amplify/auth';
import { themeOptions } from '../app/theme.js';

export function ProfilePage({ email, cloudAccount, onSignOut, themePreference = 'system', onThemeChange = () => {} }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function changePassword(event) {
    event.preventDefault();
    setMessage('');
    setError('');
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      await updatePassword({ oldPassword: currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setMessage('Your password has been changed.');
    } catch (failure) {
      setError(failure.message || 'Could not change your password.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="profile-page" aria-label="Profile settings">
    <section className="profile-card profile-appearance" aria-labelledby="profile-appearance-heading">
      <div className="eyebrow">APPEARANCE</div>
      <h2 id="profile-appearance-heading">Theme</h2>
      <p className="profile-note">Choose how the app looks. System follows your device setting.</p>
      <div className="theme-options" role="group" aria-label="Theme">
        {themeOptions.map(option => <button type="button" key={option.id} className="theme-option" aria-pressed={themePreference === option.id} onClick={() => onThemeChange(option.id)}>
          <span className="theme-option-icon" aria-hidden="true">{option.icon}</span>
          <strong>{option.label}</strong>
          <small>{option.description}</small>
        </button>)}
      </div>
    </section>

    <section className="profile-card" aria-labelledby="profile-account-heading">
      <div className="eyebrow">ACCOUNT</div>
      <h2 id="profile-account-heading">Account details</h2>
      <dl className="profile-details">
        <div><dt>Email</dt><dd>{email || 'No account email'}</dd></div>
        <div><dt>Inventory</dt><dd>{cloudAccount ? 'Shared household' : 'Stored on this device'}</dd></div>
        <div><dt>Sign-in</dt><dd>{cloudAccount ? 'Household account' : 'No account required'}</dd></div>
      </dl>
      {email && <button type="button" className="button button-light profile-signout" onClick={onSignOut}>Sign out</button>}
    </section>

    <section className="profile-card" aria-labelledby="profile-security-heading">
      <div className="eyebrow">SECURITY</div>
      <h2 id="profile-security-heading">Change password</h2>
      {cloudAccount && email ? <form className="profile-password-form" onSubmit={changePassword}>
        <label>Current password<input type="password" autoComplete="current-password" required value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} /></label>
        <label>New password<input type="password" autoComplete="new-password" minLength={12} pattern="(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).{12,}" title="Use at least 12 characters, including uppercase and lowercase letters, a number, and a symbol." required value={newPassword} onChange={event => setNewPassword(event.target.value)} /></label>
        <label>Confirm new password<input type="password" autoComplete="new-password" required value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} /></label>
        <p className="profile-password-hint">Use at least 12 characters, with uppercase and lowercase letters, a number, and a symbol.</p>
        {error && <p className="error-banner" role="alert">{error}</p>}
        {message && <p className="profile-success" role="status">{message}</p>}
        <button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Changing password…' : 'Change password'}</button>
      </form> : <p className="profile-note">Password changes are available when signed in with a household account.</p>}
    </section>
  </section>;
}
