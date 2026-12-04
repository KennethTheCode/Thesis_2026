import React, { useState, useEffect, useRef } from 'react';
import {
    sendSOSIncident,
    checkActiveUserIncident,
    getDropdownOptions,
    classifyTicketDropdown,
} from '../Admin/Incidents/IncidentApi.js';
import VoiceRecord from './VoiceRecord.jsx';

const COOLDOWN_TIME = 3000;

const DEFAULT_PRIORITIES = [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'critical', label: 'Critical' },
];

const DEFAULT_INCIDENT_TYPES = [
    { value: 'MEDICAL ASSISTANCE', label: 'Medical Assistance' },
    { value: 'VEHICULAR', label: 'Vehicular' },
    { value: 'WEATHER', label: 'Weather' },
    { value: 'FIRE', label: 'Fire' },
    { value: 'FLOOD', label: 'Flood' },
    { value: 'AMBULANCE TRANSPORT', label: 'Ambulance Transport' },
    { value: 'SHOOTING', label: 'Shooting' },
    { value: 'EARTHQUAKE', label: 'Earthquake' },
    { value: 'DROWNING', label: 'Drowning' },
];

const BARANGAY_CENTROIDS = [
    { name: 'Biñan (Poblacion)', lat: 14.3396, lng: 121.0803 },
    { name: 'Bungahan', lat: 14.3012, lng: 121.0819 },
    { name: 'Canlalay', lat: 14.3469, lng: 121.0764 },
    { name: 'Casile', lat: 14.3372, lng: 121.0912 },
    { name: 'De La Paz', lat: 14.3547, lng: 121.0868 },
    { name: 'Ganado', lat: 14.286388, lng: 121.083155 },
    { name: 'Langkiwa', lat: 14.295957, lng: 121.057463 },
    { name: 'Loma', lat: 14.2921, lng: 121.0648 },
    { name: 'Malaban', lat: 14.348201, lng: 121.089379 },
    { name: 'Malamig', lat: 14.2798, lng: 121.0785 },
    { name: 'Mampalasan', lat: 14.2875, lng: 121.0749 },
    { name: 'Platero', lat: 14.3532, lng: 121.0731 },
    { name: 'San Antonio', lat: 14.3318, lng: 121.0846 },
    { name: 'San Francisco (Halang)', lat: 14.3105, lng: 121.0694 },
    { name: 'San Jose', lat: 14.3418, lng: 121.0854 },
    { name: 'San Vicente', lat: 14.3364, lng: 121.0772 },
    { name: 'Sto. Domingo', lat: 14.3122, lng: 121.0765 },
    { name: 'Sto. Niño', lat: 14.3274, lng: 121.0738 },
    { name: 'Sto. Tomas (Calabuso)', lat: 14.3168, lng: 121.0642 },
    { name: 'Soro-soro', lat: 14.3038, lng: 121.0721 },
    { name: 'Timbao', lat: 14.2834, lng: 121.0635 },
    { name: 'Tubigan', lat: 14.3249, lng: 121.0795 },
    { name: 'Zapote', lat: 14.320307, lng: 121.082189 },
];

function detectNearestBarangay(lat, lng) {
    let closestBarangay = 'Biñan (Poblacion)';
    let shortestDistance = Infinity;

    for (const brgy of BARANGAY_CENTROIDS) {
        const dLat = lat - brgy.lat;
        const dLng = lng - brgy.lng;
        const distSq = dLat * dLat + dLng * dLng;
        if (distSq < shortestDistance) {
            shortestDistance = distSq;
            closestBarangay = brgy.name;
        }
    }
    return closestBarangay;
}

function SOS({ onActiveSOSChange }) {
    const [showModal, setShowModal] = useState(false);
    const [countdown, setCountdown] = useState(10);
    const [isCoolingDown, setIsCoolingDown] = useState(false);
    const [errorMsg, setErrorMsg] = useState('');
    const [statusMsg, setStatusMsg] = useState('');
    const [request, setRequest] = useState(null);
    const [hasActiveIncident, setHasActiveIncident] = useState(false);

    const [detectedCoords, setDetectedCoords] = useState({ lat: 14.3396, lng: 121.0803 });
    const [detectedBarangay, setDetectedBarangay] = useState('Detecting location...');
    const [gpsStatus, setGpsStatus] = useState('locating');

    const [priorityOptions, setPriorityOptions] = useState(DEFAULT_PRIORITIES);
    const [incidentTypeOptions, setIncidentTypeOptions] = useState(DEFAULT_INCIDENT_TYPES);
    const [selectedPriority, setSelectedPriority] = useState('critical');
    const [selectedIncidentType, setSelectedIncidentType] = useState('MEDICAL ASSISTANCE');
    const [updatingTicket, setUpdatingTicket] = useState(false);

    const timerRef = useRef(null);
    const lastClickRef = useRef(0);
    const latestLocationRef = useRef({
        lat: 14.3396,
        lng: 121.0803,
        barangay: 'Biñan (Poblacion)',
    });

    const currentUser = (() => {
        try {
            return JSON.parse(localStorage.getItem('user')) || null;
        } catch {
            return null;
        }
    })();

    const syncActiveSOS = (sosData) => {
        setRequest(sosData);
        if (onActiveSOSChange) {
            onActiveSOSChange(sosData);
        }
    };

    const resolveUserLocation = () => {
        return new Promise((resolve) => {
            if (!navigator.geolocation) {
                const fallback = {
                    lat: 14.3396,
                    lng: 121.0803,
                    barangay: 'Biñan (Poblacion)',
                };
                latestLocationRef.current = fallback;
                setDetectedCoords({ lat: fallback.lat, lng: fallback.lng });
                setDetectedBarangay(fallback.barangay);
                setGpsStatus('fallback');
                resolve(fallback);
                return;
            }

            setGpsStatus('locating');
            navigator.geolocation.getCurrentPosition(
                (position) => {
                    const lat = position.coords.latitude;
                    const lng = position.coords.longitude;
                    const barangay = detectNearestBarangay(lat, lng);
                    const loc = { lat, lng, barangay };

                    latestLocationRef.current = loc;
                    setDetectedCoords({ lat, lng });
                    setDetectedBarangay(barangay);
                    setGpsStatus('locked');
                    resolve(loc);
                },
                () => {
                    const fallback = {
                        lat: 14.3396,
                        lng: 121.0803,
                        barangay: 'Biñan (Poblacion)',
                    };
                    latestLocationRef.current = fallback;
                    setDetectedCoords({ lat: fallback.lat, lng: fallback.lng });
                    setDetectedBarangay(fallback.barangay);
                    setGpsStatus('fallback');
                    resolve(fallback);
                },
                { enableHighAccuracy: true, timeout: 7000, maximumAge: 10000 }
            );
        });
    };

    useEffect(() => {
        getDropdownOptions()
            .then((data) => {
                if (Array.isArray(data?.priorities) && data.priorities.length > 0) {
                    setPriorityOptions(data.priorities);
                }
                if (Array.isArray(data?.incident_types) && data.incident_types.length > 0) {
                    setIncidentTypeOptions(data.incident_types);
                }
            })
            .catch(() => {});

        const identifier = currentUser?.id || currentUser?.email;
        if (identifier) {
            checkActiveUserIncident(identifier)
                .then((res) => {
                    if (res.has_active && res.incident) {
                        setHasActiveIncident(true);
                        const ticketOrRef =
                            res.incident.ticket_number || res.incident.reference_no;
                        const activePayload = {
                            id: ticketOrRef,
                            ticketNumber: res.incident.ticket_number,
                            referenceNo: res.incident.reference_no,
                            barangay: res.incident.barangay,
                            incidentType: res.incident.incident_type,
                            latitude: res.incident.latitude,
                            longitude: res.incident.longitude,
                            nearestFacility: res.incident.nearest_facility || null,
                            status: res.incident.status,
                            createdAt: res.incident.createdAt,
                            voicemail_file_id: res.incident.voicemail_file_id,
                        };
                        syncActiveSOS(activePayload);
                        if (res.incident.barangay) setDetectedBarangay(res.incident.barangay);
                        if (res.incident.priority) setSelectedPriority(res.incident.priority);
                        if (res.incident.incident_type) {
                            setSelectedIncidentType(res.incident.incident_type);
                        }
                    }
                })
                .catch((err) => console.error('Failed to check active SOS:', err));
        }

        return () => clearInterval(timerRef.current);
    }, []);

    const openSOS = () => {
        if (hasActiveIncident) {
            setShowModal(true);
            return;
        }

        const now = Date.now();
        if (now - lastClickRef.current < COOLDOWN_TIME) {
            setIsCoolingDown(true);
            setTimeout(() => setIsCoolingDown(false), COOLDOWN_TIME - (now - lastClickRef.current));
            return;
        }
        lastClickRef.current = now;

        setCountdown(10);
        setShowModal(true);
        setErrorMsg('');
        setStatusMsg('');

        resolveUserLocation();

        let remaining = 10;
        timerRef.current = setInterval(() => {
            remaining--;
            setCountdown(remaining);

            if (remaining <= 0) {
                clearInterval(timerRef.current);
                timerRef.current = null;
                submitSOS();
            }
        }, 1000);
    };

    const submitSOS = async () => {
        const loc =
            gpsStatus === 'locked'
                ? latestLocationRef.current
                : await resolveUserLocation();

        await sendIncidentPayload(loc.lat, loc.lng, loc.barangay);
    };

    const sendIncidentPayload = async (lat, lng, autoBarangay) => {
        try {
            const payload = {
                user_id: currentUser?.id,
                email: currentUser?.email,
                contact_number: currentUser?.contact_number,
                incident_type: selectedIncidentType,
                priority: selectedPriority,
                severity: selectedPriority === 'critical' ? 'severe' : 'moderate',
                barangay: autoBarangay || detectNearestBarangay(lat, lng),
                latitude: lat,
                longitude: lng,
            };

            const data = await sendSOSIncident(payload);
            const ticketOrRef = data.ticket_number || data.reference_no || data.id;

            const activePayload = {
                id: ticketOrRef,
                ticketNumber: data.ticket_number,
                referenceNo: data.reference_no,
                barangay: data.barangay || payload.barangay,
                incidentType: data.incident_type || payload.incident_type,
                latitude: data.latitude ?? lat,
                longitude: data.longitude ?? lng,
                nearestFacility: data.nearest_facility || null,
                status: 'Pending',
                createdAt: data.created_at || new Date().toISOString(),
            };

            syncActiveSOS(activePayload);
            setHasActiveIncident(true);
        } catch (err) {
            setErrorMsg(err.message);
        }
    };

    const handleUpdateActiveTicket = async () => {
        const targetId = request?.ticketNumber || request?.id;
        if (!targetId) return;

        setUpdatingTicket(true);
        setErrorMsg('');
        setStatusMsg('');
        try {
            const updated = await classifyTicketDropdown(targetId, {
                priority: selectedPriority,
                incident_type: selectedIncidentType,
            });
            syncActiveSOS({
                ...request,
                incidentType: updated.incident_type || selectedIncidentType,
                nearestFacility: updated.nearest_facility || request.nearestFacility,
            });
            setStatusMsg('Ticket details updated & closest facility refreshed.');
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setUpdatingTicket(false);
        }
    };

    const closeSOS = () => {
        clearInterval(timerRef.current);
        timerRef.current = null;
        setShowModal(false);
    };

    return (
        <div className="bg-zinc-900 border-t border-x border-zinc-700 w-full p-5 flex items-center justify-center rounded-t-4xl">
            <div className="w-full p-3 bg-red-500/20 rounded-lg hover:bg-red-500/40 transition-colors duration-200">
                <button
                    onClick={openSOS}
                    disabled={isCoolingDown}
                    className={`text-white rounded-lg p-5 w-full font-bold text-sm transition-all ${
                        hasActiveIncident
                            ? 'bg-red-600 hover:bg-red-700 cursor-pointer'
                            : isCoolingDown
                            ? 'bg-red-600 cursor-not-allowed opacity-50'
                            : 'bg-red-500 hover:bg-red-600 cursor-pointer'
                    }`}
                >
                    {isCoolingDown
                        ? 'Wait 3s...'
                        : hasActiveIncident
                        ? 'View Active SOS'
                        : 'Click to send SOS'}
                </button>
            </div>

            {showModal && (
                <div className="bg-black/60 fixed inset-0 z-50 flex justify-center items-center p-4">
                    <div className="bg-zinc-900 p-5 rounded-4xl w-full max-w-md border border-zinc-700 flex flex-col items-center justify-between gap-4">
                        <div className="w-full flex justify-between items-center">
                            <span onClick={closeSOS} className="material-symbols-outlined text-zinc-400 cursor-pointer">close</span>
                            <p className="font-thin text-zinc-300">SOS Status</p>
                            <span className="material-symbols-outlined text-zinc-400">emergency</span>
                        </div>

                        {errorMsg && (
                            <p className="text-red-400 text-xs text-center border border-red-500/30 bg-red-500/10 p-2 rounded-lg w-full">
                                {errorMsg}
                            </p>
                        )}

                        {statusMsg && (
                            <p className="text-emerald-400 text-xs text-center border border-emerald-500/30 bg-emerald-500/10 p-2 rounded-lg w-full">
                                {statusMsg}
                            </p>
                        )}

                        {!hasActiveIncident && !request ? (
                            <div className="flex flex-col items-center gap-4 text-center w-full">
                                <div className="bg-red-500/20 p-5 rounded-full animate-pulse">
                                    <div className="bg-red-500 rounded-full w-32 h-32 flex flex-col items-center justify-center">
                                        <p className="text-white font-bold text-5xl">{countdown}</p>
                                        <p className="text-white text-sm">seconds</p>
                                    </div>
                                </div>
                                <p className="text-white font-semibold text-lg">Preparing SOS Request</p>

                                <div className="w-full px-3 py-2 rounded-lg bg-zinc-800/90 border border-zinc-700 flex items-center justify-between text-xs">
                                    <span className="text-zinc-400">Detected Barangay:</span>
                                    <span className="font-semibold text-emerald-400">
                                        {detectedBarangay}
                                    </span>
                                </div>

                                <div className="w-full grid grid-cols-2 gap-2 text-left">
                                    <div className="flex flex-col gap-1">
                                        <label className="text-[11px] text-zinc-400">Emergency Type</label>
                                        <select
                                            value={selectedIncidentType}
                                            onChange={(e) => setSelectedIncidentType(e.target.value)}
                                            className="px-2.5 py-2 rounded-lg bg-zinc-800 border border-zinc-700 text-xs text-white focus:outline-none focus:border-red-500"
                                        >
                                            {incidentTypeOptions.map((opt) => (
                                                <option key={opt.value} value={opt.value}>
                                                    {opt.label}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="flex flex-col gap-1">
                                        <label className="text-[11px] text-zinc-400">Priority Level</label>
                                        <select
                                            value={selectedPriority}
                                            onChange={(e) => setSelectedPriority(e.target.value)}
                                            className="px-2.5 py-2 rounded-lg bg-zinc-800 border border-zinc-700 text-xs text-white focus:outline-none focus:border-red-500"
                                        >
                                            {priorityOptions.map((opt) => (
                                                <option key={opt.value} value={opt.value}>
                                                    {opt.label}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                                <button
                                    onClick={closeSOS}
                                    className="border border-zinc-600 text-zinc-300 hover:bg-zinc-800 px-6 py-2.5 rounded-xl duration-300 transition-colors cursor-pointer text-sm"
                                >
                                    Cancel SOS
                                </button>
                            </div>
                        ) : (
                            <div className="flex flex-col items-center gap-3 text-center w-full">
                                <span className="material-symbols-outlined text-amber-500 text-5xl">warning</span>
                                <h2 className="text-white font-semibold text-xl">Active SOS Request</h2>
                                <div className="text-xs text-zinc-400 flex flex-col gap-0.5">
                                    {request?.ticketNumber && (
                                        <p>
                                            Ticket: <strong className="text-blue-400 font-mono">{request.ticketNumber}</strong>
                                        </p>
                                    )}
                                    {request?.referenceNo && (
                                        <p>
                                            Incident Ref: <strong className="text-white font-mono">{request.referenceNo}</strong>
                                        </p>
                                    )}
                                    <p>
                                        Barangay: <strong className="text-emerald-400">{request?.barangay || detectedBarangay}</strong>
                                    </p>
                                </div>

                                {/* Pinged Closest Facility Banner */}
                                {request?.nearestFacility && (
                                    <div className="w-full p-2.5 rounded-xl bg-blue-500/15 border border-blue-500/40 text-left text-xs space-y-0.5">
                                        <div className="flex items-center justify-between">
                                            <span className="text-[10px] uppercase tracking-wider font-bold text-blue-300">
                                                Pinged Closest Facility
                                            </span>
                                            <span className="text-[11px] font-semibold text-emerald-400">
                                                {request.nearestFacility.distance_km} km • ~{request.nearestFacility.eta_minutes} min
                                            </span>
                                        </div>
                                        <p className="font-bold text-white text-sm">
                                            {request.nearestFacility.name}
                                        </p>
                                        {request.nearestFacility.contact_number && (
                                            <p className="text-zinc-300 text-[11px]">
                                                Hotline: {request.nearestFacility.contact_number}
                                            </p>
                                        )}
                                    </div>
                                )}

                                <div className="w-full grid grid-cols-2 gap-2 text-left mt-1">
                                    <div className="flex flex-col gap-1">
                                        <label className="text-[11px] text-zinc-400">Emergency Type</label>
                                        <select
                                            value={selectedIncidentType}
                                            onChange={(e) => setSelectedIncidentType(e.target.value)}
                                            className="px-2.5 py-2 rounded-lg bg-zinc-800 border border-zinc-700 text-xs text-white focus:outline-none focus:border-red-500"
                                        >
                                            {incidentTypeOptions.map((opt) => (
                                                <option key={opt.value} value={opt.value}>
                                                    {opt.label}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="flex flex-col gap-1">
                                        <label className="text-[11px] text-zinc-400">Priority Level</label>
                                        <select
                                            value={selectedPriority}
                                            onChange={(e) => setSelectedPriority(e.target.value)}
                                            className="px-2.5 py-2 rounded-lg bg-zinc-800 border border-zinc-700 text-xs text-white focus:outline-none focus:border-red-500"
                                        >
                                            {priorityOptions.map((opt) => (
                                                <option key={opt.value} value={opt.value}>
                                                    {opt.label}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                </div>

                                <button
                                    type="button"
                                    disabled={updatingTicket}
                                    onClick={handleUpdateActiveTicket}
                                    className="w-full py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                                >
                                    {updatingTicket ? 'Updating Ticket...' : 'Update Emergency Details'}
                                </button>

                                <VoiceRecord incidentRef={request?.ticketNumber || request?.id} />
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

export default SOS;