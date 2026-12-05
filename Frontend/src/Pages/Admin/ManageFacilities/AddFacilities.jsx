import { useState } from 'react'
import { createFacility } from './Facilityapi.js'
import { SUBMIT_COOLDOWN_S } from './Facilityoptions.js'
import { useCooldown } from './Usecooldown.js'
import FacilityFields from './FacilityFields'

function toUsernameSlug(name) {
  return name
    .toLowerCase()
    .replace(/ñ/g, 'n')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
}

const emptyForm = {
  name: '',
  username: '',
  facility_type: '',
  address: '',
  barangay: '',
  contact_number: '',
  longitude: '',
  latitude: '',
  total_personnel: 10,
  available_personnel: 10,
  passkey: 'Facility123',
}

function AddFacilities({ onAdded }) {
  const [showModal, setShowModal] = useState(false)
  const [form, setForm] = useState(emptyForm)
  const [usernameTouched, setUsernameTouched] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [cooldown, startCooldown] = useCooldown(SUBMIT_COOLDOWN_S)

  const handleChange = (e) => {
    const { name, value } = e.target
    if (name === 'name') {
      setForm((prev) => ({
        ...prev,
        name: value,
        username: usernameTouched ? prev.username : toUsernameSlug(value),
      }))
      return
    }
    if (name === 'username') {
      setUsernameTouched(true)
      setForm((prev) => ({
        ...prev,
        username: value.toLowerCase().replace(/\s+/g, '-'),
      }))
      return
    }
    if (name === 'total_personnel') {
      const nextTotal = Math.max(1, Number(value) || 1)
      setForm((prev) => ({
        ...prev,
        total_personnel: nextTotal,
        available_personnel: Math.min(Number(prev.available_personnel ?? nextTotal), nextTotal),
      }))
      return
    }
    if (name === 'available_personnel') {
      const nextAvail = Math.max(0, Number(value) || 0)
      setForm((prev) => ({
        ...prev,
        available_personnel: Math.min(nextAvail, Number(prev.total_personnel || 10)),
      }))
      return
    }
    setForm({ ...form, [name]: value })
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (saving || cooldown > 0) return

    const totalP = Math.max(1, Number(form.total_personnel) || 10)
    const availP = Math.min(Math.max(0, Number(form.available_personnel ?? totalP)), totalP)

    setSaving(true)
    setError('')
    try {
      await createFacility({
        ...form,
        username: (form.username || toUsernameSlug(form.name)).trim().toLowerCase(),
        longitude: Number(form.longitude),
        latitude: Number(form.latitude),
        total_personnel: totalP,
        available_personnel: availP,
        active_requests: 0,
        passkey: (form.passkey || '').trim() || 'Facility123',
      })
      setForm(emptyForm)
      setUsernameTouched(false)
      setShowModal(false)
      onAdded?.()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
      startCooldown()
    }
  }

  const locked = saving || cooldown > 0
  const buttonText = saving ? 'Saving...' : cooldown > 0 ? `Please wait ${cooldown}s` : 'Add Facility'

  return (
    <div>
      <button
        onClick={() => setShowModal(true)}
        className="bg-red-700 text-white p-1 rounded text-sm items-center flex justify-center cursor-pointer hover:bg-red-600/20 hover:text-red-600 transition-colors duration-300"
      >
        <span className="material-symbols-outlined" style={{ fontSize: '20px' }}>add</span>Add Facility
      </button>
      {showModal && (
        <div className="bg-black/60 fixed inset-0 z-[100] flex justify-center items-center">
          <div className="bg-zinc-900 rounded w-[50vh] max-h-[95vh] overflow-y-auto flex flex-col border border-zinc-700">
            <div className="w-full p-3 border-b border-red-500 flex items-center justify-between">
              <div className="flex justify-center items-center gap-2">
                <span className="material-symbols-outlined" style={{ fontSize: '23px' }}>apartment</span>
                <p className="text-lg font-semibold">Add Facility</p>
              </div>
              <button
                onClick={() => setShowModal(false)}
                className="text-gray-500 hover:text-white cursor-pointer duration-300 transition-colors"
              >
                <span className="material-symbols-outlined" style={{ fontSize: '20px' }}>close</span>
              </button>
            </div>
            <form onSubmit={handleSubmit} className="flex flex-col gap-2 p-3">
              <FacilityFields form={form} onChange={handleChange} showPasskey />

              {error && (
                <p className="text-red-400 text-xs border border-red-500/30 bg-red-500/10 rounded p-2">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={locked}
                className="bg-red-500/20 text-red-500 hover:bg-red-600/20 cursor-pointer border border-red-500/30 text-sm transition-colors duration-300 font-bold py-2 px-4 rounded mt-4 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {buttonText}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

export default AddFacilities