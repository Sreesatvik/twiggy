import { locateDevice } from '../shared/location';
import { Icon } from '../shared/Icon';
import { useState, useRef, useEffect, type FormEvent } from 'react';
import { cities, cityCoordinates } from '../shared/options';
import { request, friendlyError } from '../api/http';
import type { Profile, Address, Diet } from '../api/types';
type Props = {
  initialSection: 'food' | 'addresses';
  token: string;
  profile: Profile;
  addresses: Address[];
  onClose: () => void;
  onProfile: (profile: Profile) => void;
  onAddresses: (addresses: Address[]) => void;
};
export function ProfileDialog({
  initialSection,
  token,
  profile,
  addresses,
  onClose,
  onProfile,
  onAddresses,
}: Props) {
  const [section, setSection] = useState(initialSection);
  const [adding, setAdding] = useState(!addresses.length);
  const [notice, setNotice] = useState('');
  const [located, setLocated] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const [settingsDiet, setSettingsDiet] = useState<Diet>(profile.diet);
  const [settingsCity, setSettingsCity] = useState(profile.city);
  const [settingsBudget, setSettingsBudget] = useState(profile.budget);
  const [settingsAllergens, setSettingsAllergens] = useState(
    profile.allergens.join(', '),
  );
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const center = cityCoordinates[profile.city] ?? cityCoordinates.Bengaluru;
  const [addressLabel, setAddressLabel] = useState('Home');
  const [addressText, setAddressText] = useState('');
  const [addressCity, setAddressCity] = useState(profile.city);
  const [addressLatitude, setAddressLatitude] = useState(
    String(profile.latitude ?? center.latitude),
  );
  const [addressLongitude, setAddressLongitude] = useState(
    String(profile.longitude ?? center.longitude),
  );
  const [addressBusy, setAddressBusy] = useState(false);
  const defaultAddress = addresses.find((address) => address.isDefault);
  useEffect(() => {
    modal.current?.showModal();
  }, []);
  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setSettingsBusy(true);
    setNotice('');
    setSettingsError('');
    try {
      const nextProfile = await request<Profile>('/api/profile', token, {
        method: 'PATCH',
        body: JSON.stringify({
          diet: settingsDiet,
          city: settingsCity,
          budget: Number(settingsBudget),
          allergens: settingsAllergens
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean),
        }),
      });
      onProfile(nextProfile);
      setNotice('Preferences saved.');
      if (addressCity !== settingsCity) {
        setLocated(false);
        setAddressCity(settingsCity);
        const center =
          cityCoordinates[settingsCity] ?? cityCoordinates.Bengaluru;
        setAddressLatitude(String(center.latitude));
        setAddressLongitude(String(center.longitude));
      }
      if (!defaultAddress || defaultAddress.city !== settingsCity) {
        setSection('addresses');
        setAdding(true);
        setNotice(`Add a delivery address in ${settingsCity} before ordering.`);
      }
    } catch (error) {
      setSettingsError(friendlyError(error));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function saveAddress(event: FormEvent) {
    event.preventDefault();
    setAddressBusy(true);
    setNotice('');
    setSettingsError('');
    try {
      const created = await request<Address>('/api/addresses', token, {
        method: 'POST',
        body: JSON.stringify({
          label: addressLabel.trim() || 'Home',
          addressText: addressText.trim(),
          city: addressCity,
          latitude: Number(addressLatitude),
          longitude: Number(addressLongitude),
          isDefault:
            addresses.length === 0 ||
            Boolean(defaultAddress && defaultAddress.city !== addressCity),
        }),
      });
      const nextAddresses = [
        ...addresses.map((item) =>
          created.isDefault ? { ...item, isDefault: false } : item,
        ),
        created,
      ];
      onAddresses(nextAddresses);
      setAddressText('');
      manual.current = false;
      setLocated(false);
      setAdding(false);
      setNotice('Address saved.');
      if (
        !addresses.length ||
        (defaultAddress && defaultAddress.city !== addressCity)
      )
        onClose();
    } catch (error) {
      setSettingsError(friendlyError(error));
    } finally {
      setAddressBusy(false);
    }
  }

  async function setDefaultAddress(address: Address) {
    setNotice('');
    setSettingsError('');
    try {
      await request<Address>(
        `/api/addresses/${encodeURIComponent(address.id)}`,
        token,
        {
          method: 'PATCH',
          body: JSON.stringify({ isDefault: true }),
        },
      );
      onAddresses(
        addresses.map((item) => ({
          ...item,
          isDefault: item.id === address.id,
        })),
      );
    } catch (error) {
      setSettingsError(friendlyError(error));
    }
  }

  const [locationNote, setLocationNote] = useState('');
  const [locating, setLocating] = useState(false);
  const [attempt, retry] = useState(0);
  const manual = useRef(false);
  const editingAddress = section === 'addresses' && adding;
  function manualLocation() {
    manual.current = true;
    setLocating(false);
    setLocated(false);
    setLocationNote('');
  }
  useEffect(() => {
    if (!editingAddress || manual.current || located) return;
    let active = true;
    setLocating(true);
    setLocationNote('');
    locateDevice()
      .then((fix) => {
        if (!active || manual.current) return;
        if (fix.city !== addressCity) {
          setLocationNote(
            `Detected ${fix.city}. Keeping ${addressCity} for delivery. To use your location, select ${fix.city} and retry.`,
          );
          return;
        }
        setLocated(true);
        setAddressLatitude(String(fix.latitude));
        setAddressLongitude(String(fix.longitude));
        setLocationNote('Current location will be saved with this address.');
      })
      .catch((error) => {
        if (active && !manual.current) setLocationNote(error.message);
      })
      .finally(() => {
        if (active) setLocating(false);
      });
    return () => {
      active = false;
    };
  }, [editingAddress, addressCity, attempt]);
  return (
    <dialog
      className="account-panel"
      ref={modal}
      onCancel={onClose}
      aria-labelledby="settings-title"
    >
      <div className="modal-header">
        <h2 id="settings-title">Your account</h2>
        <button aria-label="Close settings" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="account-switch">
        {(['food', 'addresses'] as const).map((id) => (
          <button
            key={id}
            disabled={settingsBusy || addressBusy}
            aria-pressed={section === id}
            onClick={() => {
              setSection(id);
              setSettingsError('');
              setNotice('');
            }}
          >
            <Icon name={id === 'food' ? 'user' : 'pin'} />
            {id === 'food' ? 'Preferences' : 'Addresses'}
          </button>
        ))}
      </div>
      {notice && <p role="status">{notice}</p>}
      {section === 'food' ? (
        <form onSubmit={saveProfile}>
          <h3>Food preferences</h3>
          <p>Genie checks your diet and allergens before adding food.</p>
          <div className="field-grid">
            <label className="field-label">
              Diet
              <select
                value={settingsDiet}
                onChange={(event) =>
                  setSettingsDiet(event.target.value as Diet)
                }
              >
                <option value="veg">Vegetarian</option>
                <option value="jain">Jain</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-vegetarian</option>
              </select>
            </label>
            <label className="field-label">
              City
              <select
                value={settingsCity}
                onChange={(event) => setSettingsCity(event.target.value)}
              >
                {cities.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="field-grid">
            <label className="field-label">
              Order budget (₹)
              <input
                type="number"
                min="0"
                value={settingsBudget}
                onChange={(event) =>
                  setSettingsBudget(Number(event.target.value))
                }
              />
            </label>
            <label className="field-label">
              Allergens
              <input
                value={settingsAllergens}
                onChange={(event) => setSettingsAllergens(event.target.value)}
                placeholder="peanut, shellfish"
              />
            </label>
          </div>
          <p>Separate allergens with commas.</p>
          <button className="primary" type="submit" disabled={settingsBusy}>
            {settingsBusy ? 'Saving…' : 'Save preferences'}
          </button>
        </form>
      ) : (
        <div>
          <h3>{adding ? 'Add an address' : 'Delivery addresses'}</h3>
          {!adding && (
            <>
              {addresses.length ? (
                <div className="saved-addresses">
                  {addresses.map((address) => (
                    <div
                      className={`saved-address ${address.isDefault ? 'default' : ''}`}
                      key={address.id}
                    >
                      <Icon name="pin" />
                      <div>
                        <strong>
                          {address.label}
                          {address.isDefault && (
                            <span className="default-tag">Default</span>
                          )}
                        </strong>
                        <span>
                          {address.addressText}, {address.city}
                        </span>
                      </div>
                      {!address.isDefault && (
                        <button onClick={() => void setDefaultAddress(address)}>
                          Make default
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="address-empty">
                  No address saved yet. Add one below to enable checkout.
                </div>
              )}
              <button className="primary" onClick={() => setAdding(true)}>
                + Add address
              </button>
            </>
          )}
          {adding && (
            <form onSubmit={saveAddress}>
              <div className="field-grid">
                <label className="field-label">
                  Label
                  <input
                    value={addressLabel}
                    onChange={(event) => setAddressLabel(event.target.value)}
                    placeholder="Home"
                  />
                </label>
                <label className="field-label">
                  City
                  <select
                    value={addressCity}
                    onChange={(event) => {
                      manualLocation();
                      setAddressCity(event.target.value);
                      const center =
                        cityCoordinates[event.target.value] ??
                        cityCoordinates.Bengaluru;
                      setAddressLatitude(String(center.latitude));
                      setAddressLongitude(String(center.longitude));
                    }}
                  >
                    {cities.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="field-label">
                Full delivery address
                <textarea
                  required
                  value={addressText}
                  onChange={(event) => setAddressText(event.target.value)}
                  rows={2}
                  placeholder="Flat, street, landmark, area"
                />
              </label>
              <div className="coordinates-heading">
                <span>
                  {located ? 'Location updated' : 'Delivery estimate'}
                </span>
                <button
                  type="button"
                  disabled={locating}
                  onClick={() => {
                    manual.current = false;
                    setLocated(false);
                    retry((n) => n + 1);
                  }}
                >
                  {locating ? 'Locating…' : 'Use my location'}
                </button>
              </div>
              <details>
                <summary>Adjust coordinates</summary>
                <div className="field-grid coordinate-fields">
                  <label className="field-label">
                    Latitude
                    <input
                      type="number"
                      step="any"
                      required
                      value={addressLatitude}
                      onChange={(event) => {
                        manualLocation();
                        setAddressLatitude(event.target.value);
                      }}
                    />
                  </label>
                  <label className="field-label">
                    Longitude
                    <input
                      type="number"
                      step="any"
                      required
                      value={addressLongitude}
                      onChange={(event) => {
                        manualLocation();
                        setAddressLongitude(event.target.value);
                      }}
                    />
                  </label>
                </div>
              </details>
              <p role="status">
                {locationNote ||
                  'Without a precise location, delivery times are approximate.'}
              </p>
              <button
                className="button button-secondary"
                type="submit"
                disabled={locating || addressBusy || !addressText.trim()}
              >
                {addressBusy
                  ? 'Saving…'
                  : addresses.length
                    ? 'Save this address'
                    : 'Save delivery address'}
              </button>
              {!!addresses.length && (
                <button
                  type="button"
                  onClick={() => {
                    setAdding(false);
                    setSettingsError('');
                  }}
                >
                  Cancel
                </button>
              )}
            </form>
          )}
        </div>
      )}
      {settingsError && (
        <div className="form-error settings-error" role="alert">
          {settingsError}
        </div>
      )}
    </dialog>
  );
}
