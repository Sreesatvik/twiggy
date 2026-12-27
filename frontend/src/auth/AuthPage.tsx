import { Thali } from '../landing/Thali';
import { useState, useEffect, useRef, type FormEvent } from 'react';
import { Brand } from '../shared/Brand';
import { cities } from '../shared/options';
import { readResponse, request, friendlyError } from '../api/http';
import type { Session, Profile, Address, Cart, Diet } from '../api/types';
type Props = {
  draft: string;
  initialCity: string;
  initialMode: 'signup' | 'login';
  onBack: () => void;
  onLogin: (session: Session) => void;
};
export function AuthPage({
  initialCity,
  draft,
  initialMode,
  onBack,
  onLogin,
}: Props) {
  const [authMode, setAuthMode] = useState<'signup' | 'login'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signupDiet, setSignupDiet] = useState<Diet>('veg');
  const [signupCity, setSignupCity] = useState(initialCity);
  const [signupAllergens, setSignupAllergens] = useState('');
  const [signupBudget, setSignupBudget] = useState('500');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [preferences, setPreferences] = useState(false);
  const [visible, setVisible] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [preferences, authMode]);
  const signup = authMode === 'signup';
  function changeStep(next: boolean) {
    setVisible(false);
    setAuthError('');
    setPreferences(next);
  }
  async function loadWorkspace(accessToken: string) {
    const [userResult, addressResult, cartResult] = await Promise.all([
      request<{ profile: Profile }>('/api/profile', accessToken),
      request<{ addresses: Address[] }>('/api/addresses', accessToken),
      request<Cart>('/api/cart', accessToken),
    ]);
    return {
      profile: userResult.profile,
      addresses: addressResult.addresses,
      cart: cartResult,
    };
  }
  async function authenticate(event: FormEvent) {
    event.preventDefault();
    setAuthError('');
    if (authBusy) return;
    if (signup && !preferences) {
      changeStep(true);
      return;
    }
    setAuthBusy(true);
    try {
      const signupBody = {
        email,
        password,
        diet: signupDiet,
        city: signupCity,
        budget: Number(signupBudget),
        allergens: signupAllergens
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean),
      };
      const response = await fetch(
        authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(
            authMode === 'signup' ? signupBody : { email, password },
          ),
        },
      );
      const data = await readResponse<{
        token: string;
        csrfToken: string;
        user: { profile: Profile };
      }>(response);
      const workspace = await loadWorkspace(data.token);
      onLogin({ ...workspace, token: data.token, csrfToken: data.csrfToken });
    } catch (error) {
      setAuthError(friendlyError(error));
    } finally {
      setAuthBusy(false);
    }
  }

  return (
    <main className="account">
      <section className="account-art" aria-label="Twiggy Genie">
        <Brand />
        <Thali />
      </section>
      <section className="account-body">
        <button
          className="account-back"
          disabled={authBusy}
          onClick={() => (preferences ? changeStep(false) : onBack())}
        >
          ← {preferences ? 'Edit account details' : 'Home'}
        </button>
        <form className="account-form" onSubmit={authenticate}>
          {signup && (
            <div className="progress">
              Step {preferences ? 2 : 1} of 2 <i />
              <i className={preferences ? 'filled' : 'remaining'} />
            </div>
          )}
          <h1 key={authMode + preferences} ref={heading} tabIndex={-1}>
            {preferences
              ? 'Your food preferences'
              : signup
                ? 'Join Twiggy'
                : 'Welcome back'}
          </h1>
          {draft && (
            <div className="request-note">
              Your request<strong>{draft}</strong>
            </div>
          )}
          <fieldset disabled={authBusy}>
            {preferences ? (
              <div key="preferences">
                <div className="account-grid">
                  <label>
                    Delivery city
                    <select
                      value={signupCity}
                      onChange={(e) => setSignupCity(e.target.value)}
                    >
                      {cities.map((city) => (
                        <option key={city}>{city}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Budget (₹)
                    <input
                      type="number"
                      required
                      min="0"
                      max="100000"
                      value={signupBudget}
                      onChange={(e) => setSignupBudget(e.target.value)}
                    />
                  </label>
                </div>
                <fieldset className="diet-options">
                  <legend>What do you eat?</legend>
                  {(['veg', 'jain', 'eggetarian', 'nonveg'] as const).map(
                    (diet, i) => (
                      <label key={diet}>
                        <input
                          type="radio"
                          name="diet"
                          checked={signupDiet === diet}
                          onChange={() => setSignupDiet(diet)}
                        />
                        {
                          [
                            'Vegetarian',
                            'Jain',
                            'Eggetarian',
                            'Non-vegetarian',
                          ][i]
                        }
                      </label>
                    ),
                  )}
                </fieldset>
                <label>
                  Food allergies (optional)
                  <input
                    value={signupAllergens}
                    onChange={(e) => setSignupAllergens(e.target.value)}
                    placeholder="e.g. peanut, milk"
                  />
                </label>
                <small>Separate each allergen with a comma.</small>
              </div>
            ) : (
              <div key="details">
                <label>
                  Email address
                  <input
                    required
                    type="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </label>
                <label htmlFor="password">Password</label>
                <div className="password-entry">
                  <input
                    id="password"
                    required
                    autoComplete={signup ? 'new-password' : 'current-password'}
                    type={visible ? 'text' : 'password'}
                    minLength={signup ? 10 : undefined}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setVisible(!visible)}
                    aria-label={visible ? 'Hide password' : 'Show password'}
                  >
                    {visible ? 'Hide' : 'Show'}
                  </button>
                </div>
                {signup && <small>Use at least 10 characters.</small>}
              </div>
            )}
            {authError && (
              <div className="form-error" role="alert">
                {authError}
              </div>
            )}
            <button className="primary" type="submit">
              {authBusy
                ? 'Please wait…'
                : preferences
                  ? 'Create account'
                  : signup
                    ? 'Continue'
                    : 'Log in'}{' '}
              <span aria-hidden="true">→</span>
            </button>
          </fieldset>
          {!preferences && (
            <p>
              {signup ? 'Already have an account?' : 'New to Twiggy?'}{' '}
              <button
                disabled={authBusy}
                type="button"
                onClick={() => {
                  setAuthMode(signup ? 'login' : 'signup');
                  changeStep(false);
                  setPassword('');
                }}
              >
                {signup ? 'Log in' : 'Sign up'}
              </button>
            </p>
          )}
        </form>
      </section>
    </main>
  );
}
