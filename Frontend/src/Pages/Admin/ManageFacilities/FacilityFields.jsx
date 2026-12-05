import { BARANGAYS, FACILITY_TYPES } from './Facilityoptions.js'

function FacilityFields({ form, onChange, showPasskey = false, isEdit = false }) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <label className="text-xs text-zinc-400">Facility Name</label>
        <input
          type="text"
          name="name"
          value={form.name || ''}
          onChange={onChange}
          required
          placeholder="e.g., Ospital ng Biñan"
          className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-xs text-zinc-400 flex items-center justify-between">
          <span>Facility Username (Login ID)</span>
          <span className="text-[10px] text-zinc-500">lowercase, letters/numbers/._-</span>
        </label>
        <input
          type="text"
          name="username"
          value={form.username || ''}
          onChange={onChange}
          required
          placeholder="e.g., ospital-ng-binan"
          className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm font-mono text-emerald-300 focus:outline-none focus:border-red-500"
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-400">Facility Type</label>
          <select
            name="facility_type"
            value={form.facility_type || ''}
            onChange={onChange}
            required
            className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
          >
            <option value="">Select type</option>
            {FACILITY_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-400">Barangay</label>
          <select
            name="barangay"
            value={form.barangay || ''}
            onChange={onChange}
            required
            className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
          >
            <option value="">Select barangay</option>
            {BARANGAYS.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-xs text-zinc-400">Address</label>
        <input
          type="text"
          name="address"
          value={form.address || ''}
          onChange={onChange}
          required
          placeholder="Street / Landmark"
          className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
        />
      </div>

      <div className="flex flex-col gap-1">
        <label className="text-xs text-zinc-400">Contact Number</label>
        <input
          type="text"
          name="contact_number"
          value={form.contact_number || ''}
          onChange={onChange}
          required
          placeholder="e.g., (049) 511-1234"
          className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-400">Longitude (X)</label>
          <input
            type="number"
            step="any"
            name="longitude"
            value={form.longitude ?? ''}
            onChange={onChange}
            required
            placeholder="121.0803"
            className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-400">Latitude (Y)</label>
          <input
            type="number"
            step="any"
            name="latitude"
            value={form.latitude ?? ''}
            onChange={onChange}
            required
            placeholder="14.3396"
            className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-400">Total Personnel</label>
          <input
            type="number"
            min="1"
            max="500"
            name="total_personnel"
            value={form.total_personnel ?? 10}
            onChange={onChange}
            required
            className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-400">Available Personnel</label>
          <input
            type="number"
            min="0"
            max={form.total_personnel ?? 500}
            name="available_personnel"
            value={form.available_personnel ?? 10}
            onChange={onChange}
            required
            className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
          />
        </div>
      </div>

      {(showPasskey || isEdit) && (
        <div className="flex flex-col gap-1">
          <label className="text-xs text-zinc-400">
            {isEdit ? 'New Facility Passkey (leave blank to keep current)' : 'Facility Passkey'}
          </label>
          <input
            type="text"
            name="passkey"
            value={form.passkey || ''}
            onChange={onChange}
            required={!isEdit}
            placeholder={isEdit ? 'Leave blank to keep existing passkey' : 'Facility123'}
            className="px-3 py-2 rounded bg-zinc-800 border border-zinc-700 text-sm text-white focus:outline-none focus:border-red-500"
          />
        </div>
      )}
    </>
  )
}

export default FacilityFields