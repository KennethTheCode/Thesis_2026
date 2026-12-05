import React, { useState, useEffect, useRef } from 'react';
import {
    sendSOSIncident,
    checkActiveUserIncident,
    getDropdownOptions,
    classifyTicketDropdown,
    getIncidentWSUrl,
} from '../Admin/Incidents/IncidentApi.js';
import VoiceRecord from './VoiceRecord.jsx';
import CalmingModal from './CalmingModal.jsx';

const COOLDOWN_TIME = 3000;
const SWIPE_COMPLETE_RATIO = 0.82;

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

function normalizeIncidentOptions(rawOptions) {
    if (!Array.isArray(rawOptions) || rawOptions.length === 0) {
        return DEFAULT_INCIDENT_TYPES;
    }
    return rawOptions.map((opt) => {
        if (typeof opt === 'string') {
            return { value: opt.trim().toUpperCase(), label: opt };
        }
        const val = String(opt.value ?? opt.label ?? '').trim().toUpperCase();
        const lbl = opt.label ?? opt.value ?? val;
        return { value: val, label: lbl };
    });
}

function SOS({ onActiveSOSChange }) {
    const [showModal, setShowModal] = useState(false);
    const [showCalmingModal, setShowCalmingModal] = useState(false);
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

    // Swipe-to-SOS gesture state
    const [dragX, setDragX] = useState(0);
    const [isDragging, setIsDragging] = useState(false);
    const [maxSlide, setMaxSlide] = useState(0);

    const trackRef = useRef(null);
    const thumbRef = useRef(null);
    const startXRef = useRef(0);
    const dragXRef = useRef(0);
    const isDraggingRef = useRef(false);

    const timerRef = useRef(null);
    const lastClickRef = useRef(0);
    const requestRef = useRef(null);
    const wasAcceptedRef = useRef(false);

    // Refs prevent stale closures inside callbacks
    const latestIncidentTypeRef = useRef(selectedIncidentType);
    const latestPriorityRef = useRef(selectedPriority);
    const gpsStatusRef = useRef(gpsStatus);
    const latestLocationRef = useRef({
        lat: 14.3396,
        lng: 121.0803,
        barangay: 'Biñan (Poblacion)',
    });

    const handleIncidentTypeChange = (val) => {
        const normalized = String(val || '').trim().toUpperCase();
        setSelectedIncidentType(normalized);
        latestIncidentTypeRef.current = normalized;
    };

    const handlePriorityChange = (val) => {
        setSelectedPriority(val);
        latestPriorityRef.current = val;
    };

    const currentUser = (() => {
        try {
            return JSON.parse(localStorage.getItem('user')) || null;
        } catch {
            return null;
        }
    })();

    const syncActiveSOS = (sosData) => {
        const nowAccepted =
            Boolean(sosData?.assigned_facility) &&
            (sosData?.status || '').trim().toLowerCase() === 'dispatched';

        requestRef.current = sosData;
        setRequest(sosData);
        if (onActiveSOSChange) {
            onActiveSOSChange(sosData);
        }

        // Automatically pop up the modal when the facility accepts & dispatches the ticket
        if (nowAccepted && !wasAcceptedRef.current) {
            setShowModal(false);
            setShowCalmingModal(true);
        }
        wasAcceptedRef.current = nowAccepted;
    };

    const computeMaxSlide = () => {
        const trackWidth = trackRef.current?.offsetWidth || 0;
        const thumbWidth = thumbRef.current?.offsetWidth || 56;
        const travel = Math.max(0, trackWidth - thumbWidth - 8);
        setMaxSlide(travel);
        return travel;
    };

    useEffect(() => {
        computeMaxSlide();
        window.addEventListener('resize', computeMaxSlide);
        return () => window.removeEventListener('resize', computeMaxSlide);
    }, [hasActiveIncident, isCoolingDown]);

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
                gpsStatusRef.current = 'fallback';
                resolve(fallback);
                return;
            }

            setGpsStatus('locating');
            gpsStatusRef.current = 'locating';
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
                    gpsStatusRef.current = 'locked';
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
                    gpsStatusRef.current = 'fallback';
                    resolve(fallback);
                },
                { enableHighAccuracy: true, timeout: 7000, maximumAge: 10000 }
            );
        });
    };

    const refreshActiveIncident = () => {
        const identifier = currentUser?.id || currentUser?.email;
        if (!identifier) return;

        checkActiveUserIncident(identifier)
            .then((res) => {
                if (res.has_active && res.incident) {
                    setHasActiveIncident(true);
                    const ticketOrRef =
                        res.incident.ticket_number || res.incident.reference_no;
                    const activeType = (res.incident.incident_type || 'MEDICAL ASSISTANCE')
                        .trim()
                        .toUpperCase();
                    const activePayload = {
                        id: ticketOrRef,
                        ticketNumber: res.incident.ticket_number,
                        referenceNo: res.incident.reference_no,
                        barangay: res.incident.barangay,
                        incidentType: activeType,
                        latitude: res.incident.latitude,
                        longitude: res.incident.longitude,
                        assigned_facility: res.incident.assigned_facility || null,
                        status: res.incident.status,
                        createdAt: res.incident.createdAt,
                        voicemail_file_id: res.incident.voicemail_file_id,
                    };
                    syncActiveSOS(activePayload);

                    const accepted =
                        Boolean(activePayload.assigned_facility) &&
                        (activePayload.status || '').trim().toLowerCase() === 'dispatched';
                    if (!accepted && !requestRef.current) {
                        setShowCalmingModal(true);
                    }

                    if (res.incident.barangay) setDetectedBarangay(res.incident.barangay);
                    if (res.incident.priority) handlePriorityChange(res.incident.priority);
                    if (res.incident.incident_type) handleIncidentTypeChange(activeType);
                } else if (requestRef.current) {
                    setHasActiveIncident(false);
                    syncActiveSOS(null);
                    setShowModal(false);
                    setShowCalmingModal(false);
                }
            })
            .catch((err) => console.error('Failed to check active SOS:', err));
    };

    useEffect(() => {
        getDropdownOptions()
            .then((data) => {
                if (Array.isArray(data?.priorities) && data.priorities.length > 0) {
                    setPriorityOptions(data.priorities);
                }
                if (Array.isArray(data?.incident_types) && data.incident_types.length > 0) {
                    const normalized = normalizeIncidentOptions(data.incident_types);
                    setIncidentTypeOptions(normalized);
                }
            })
            .catch(() => {});

        refreshActiveIncident();
        const pollTimer = setInterval(refreshActiveIncident, 5000);

        return () => {
            clearInterval(timerRef.current);
            clearInterval(pollTimer);
        };
    }, []);

    // Real-time WebSocket sync for facility acceptance/dispatch, return, or resolution
    useEffect(() => {
        let ws;
        let reconnectTimer;
        let isUnmounted = false;

        const connectWS = () => {
            try {
                ws = new WebSocket(getIncidentWSUrl());
                ws.onmessage = (event) => {
                    try {
                        const msg = JSON.parse(event.data);
                        const active = requestRef.current;
                        if (!active) return;

                        const matchesRef =
                            msg?.data?.reference_no &&
                            (msg.data.reference_no === active.referenceNo ||
                                msg.data.reference_no === active.id);

                        if (!matchesRef) return;

                        if (msg.event === 'INCIDENT_RETURNED') {
                            syncActiveSOS({
                                ...active,
                                status: 'pending',
                                assigned_facility: null,
                            });
                            setShowCalmingModal(true);
                        } else if (
                            msg.event === 'INCIDENT_STATUS_UPDATED' ||
                            msg.event === 'FACILITY_INCIDENT_UPDATED'
                        ) {
                            const nextStatus = (msg.data.status || active.status || '').toLowerCase();
                            if (nextStatus === 'resolved' || nextStatus === 'rejected') {
                                setHasActiveIncident(false);
                                syncActiveSOS(null);
                                setShowModal(false);
                                setShowCalmingModal(false);
                                return;
                            }
                            syncActiveSOS({
                                ...active,
                                status: msg.data.status || active.status,
                                assigned_facility:
                                    msg.data.assigned_facility !== undefined
                                        ? msg.data.assigned_facility
                                        : active.assigned_facility,
                            });
                        } else if (msg.event === 'VOICEMAIL_ATTACHED') {
                            syncActiveSOS({
                                ...active,
                                voicemail_file_id: msg.data.voicemail_file_id,
                            });
                        }
                    } catch {
                        // Ignore malformed WS payloads
                    }
                };

                ws.onclose = () => {
                    if (!isUnmounted) {
                        reconnectTimer = setTimeout(connectWS, 3000);
                    }
                };
            } catch {
                // Ignore WS init failures
            }
        };

        connectWS();
        return () => {
            isUnmounted = true;
            clearTimeout(reconnectTimer);
            if (ws) ws.close();
        };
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

    // Pointer handlers for Swipe Right to Send SOS
    const handlePointerDown = (e) => {
        if (isCoolingDown || hasActiveIncident) return;
        const travel = computeMaxSlide();
        if (travel <= 0) return;

        isDraggingRef.current = true;
        setIsDragging(true);
        startXRef.current = e.clientX - dragXRef.current;

        if (e.currentTarget.setPointerCapture) {
            e.currentTarget.setPointerCapture(e.pointerId);
        }
    };

    const handlePointerMove = (e) => {
        if (!isDraggingRef.current) return;
        const currentMax = maxSlide || computeMaxSlide();
        const rawDelta = e.clientX - startXRef.current;
        const clamped = Math.max(0, Math.min(rawDelta, currentMax));
        dragXRef.current = clamped;
        setDragX(clamped);
    };

    const handlePointerEnd = () => {
        if (!isDraggingRef.current) return;
        isDraggingRef.current = false;
        setIsDragging(false);

        const currentMax = maxSlide || computeMaxSlide();
        const completed = currentMax > 0 && dragXRef.current >= currentMax * SWIPE_COMPLETE_RATIO;

        dragXRef.current = 0;
        setDragX(0);

        if (completed) {
            if (navigator.vibrate) {
                navigator.vibrate(60);
            }
            openSOS();
        }
    };

    const submitSOS = async () => {
        const loc =
            gpsStatusRef.current === 'locked'
                ? latestLocationRef.current
                : await resolveUserLocation();

        await sendIncidentPayload(loc.lat, loc.lng, loc.barangay);
    };

    const sendIncidentPayload = async (lat, lng, autoBarangay) => {
        try {
            const chosenType = latestIncidentTypeRef.current;
            const chosenPriority = latestPriorityRef.current;

            const payload = {
                user_id: currentUser?.id,
                email: currentUser?.email,
                contact_number: currentUser?.contact_number,
                incident_type: chosenType,
                priority: chosenPriority,
                severity: chosenPriority === 'critical' ? 'severe' : 'moderate',
                barangay: autoBarangay || detectNearestBarangay(lat, lng),
                latitude: lat,
                longitude: lng,
            };

            const data = await sendSOSIncident(payload);
            const ticketOrRef = data.ticket_number || data.reference_no || data.id;
            const confirmedType = (data.incident_type || chosenType).trim().toUpperCase();

            const activePayload = {
                id: ticketOrRef,
                ticketNumber: data.ticket_number,
                referenceNo: data.reference_no,
                barangay: data.barangay || payload.barangay,
                incidentType: confirmedType,
                latitude: data.latitude ?? lat,
                longitude: data.longitude ?? lng,
                assigned_facility: data.assigned_facility || null,
                status: 'pending',
                createdAt: data.created_at || new Date().toISOString(),
            };

            syncActiveSOS(activePayload);
            setHasActiveIncident(true);
            setShowModal(false);
            setShowCalmingModal(true);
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
            const confirmedType = (updated.incident_type || selectedIncidentType)
                .trim()
                .toUpperCase();
            syncActiveSOS({
                ...request,
                incidentType: confirmedType,
                assigned_facility: updated.assigned_facility || request.assigned_facility || null,
            });
            setStatusMsg('Emergency type & priority updated.');
        } catch (err) {
            setErrorMsg(err.message);
        } finally {
            setUpdatingTicket(false);
        }
    };

    const closeSOS = () => {
        clearInterval(timerRef.current);
        timerRef.current = null;
        dragXRef.current = 0;
        setDragX(0);
        setShowModal(false);
    };

    const swipeProgress = maxSlide > 0 ? Math.min(1, dragX / maxSlide) : 0;

    // Display the assigned response facility ONLY once the facility accepts & dispatches the ticket
    const isFacilityAcceptedAndDispatched =
        Boolean(request?.assigned_facility) &&
        (request?.status || '').trim().toLowerCase() === 'dispatched';

    return (
        <div className="bg-zinc-900 border-t border-x border-zinc-700 w-full p-5 flex items-center justify-center rounded-t-4xl">
            <div className="w-full p-2.5 rounded-2xl">
                {hasActiveIncident ? (
                    <div className="flex flex-col sm:flex-row gap-2 w-full">
                        <button
                            type="button"
                            onClick={() => setShowCalmingModal(true)}
                            className={`flex-1 rounded-xl p-4 font-bold text-sm transition-colors cursor-pointer flex items-center justify-center gap-2 border ${
                                isFacilityAcceptedAndDispatched
                                    ? 'bg-emerald-600/20 hover:bg-emerald-600/30 border-emerald-500/40 text-emerald-200'
                                    : 'bg-teal-600/20 hover:bg-teal-600/30 border-teal-500/40 text-teal-200'
                            }`}
                        >
                            <span className="material-symbols-outlined text-lg">
                                {isFacilityAcceptedAndDispatched ? 'local_hospital' : 'self_improvement'}
                            </span>
                            <span>
                                {isFacilityAcceptedAndDispatched
                                    ? `Dispatched: ${request.assigned_facility.name}`
                                    : 'Breathing Guide (Awaiting Unit)'}
                            </span>
                        </button>

                        <button
                            type="button"
                            onClick={openSOS}
                            className="flex-1 text-white rounded-xl p-4 font-bold text-sm bg-red-600 hover:bg-red-700 transition-colors cursor-pointer flex items-center justify-center gap-2"
                        >
                            <span className="material-symbols-outlined text-lg animate-pulse">
                                emergency
                            </span>
                            <span>View Active SOS</span>
                        </button>
                    </div>
                ) : (
                    <div
                        ref={trackRef}
                        className={`relative w-full h-16 rounded-xl bg-zinc-950/90 border border-red-500/40 overflow-hidden select-none flex items-center justify-center ${
                            isCoolingDown ? 'opacity-50 cursor-not-allowed' : ''
                        }`}
                    >
                        {/* Red progress fill trailing behind the swipe thumb */}
                        <div
                            className={`absolute inset-y-0 left-0 bg-gradient-to-r from-red-700 to-red-500 pointer-events-none ${
                                isDragging ? '' : 'transition-all duration-300 ease-out'
                            }`}
                            style={{
                                width: dragX > 0 ? `${dragX + 60}px` : '0px',
                            }}
                        />

                        {/* Centered swipe prompt label */}
                        <div
                            className="relative z-10 flex items-center gap-1.5 pointer-events-none px-14 text-center"
                            style={{ opacity: Math.max(0.15, 1 - swipeProgress * 1.15) }}
                        >
                            <span className="text-white font-bold text-sm tracking-wide">
                                {isCoolingDown ? 'Wait 3s...' : 'Swipe right to send SOS'}
                            </span>
                            {!isCoolingDown && (
                                <span className="material-symbols-outlined text-red-400 text-lg animate-pulse">
                                    keyboard_double_arrow_right
                                </span>
                            )}
                        </div>

                        {/* Draggable SOS Slider Handle */}
                        <div
                            ref={thumbRef}
                            role="slider"
                            aria-label="Swipe right to send SOS"
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.round(swipeProgress * 100)}
                            tabIndex={0}
                            onPointerDown={handlePointerDown}
                            onPointerMove={handlePointerMove}
                            onPointerUp={handlePointerEnd}
                            onPointerCancel={handlePointerEnd}
                            style={{
                                transform: `translateX(${dragX}px)`,
                                touchAction: 'none',
                            }}
                            className={`absolute left-1 top-1 bottom-1 w-14 rounded-lg bg-red-500 hover:bg-red-600 active:bg-red-600 shadow-lg shadow-red-950/60 flex items-center justify-center z-20 ${
                                isCoolingDown
                                    ? 'cursor-not-allowed'
                                    : isDragging
                                    ? 'cursor-grabbing scale-[0.98]'
                                    : 'cursor-grab transition-transform duration-300 ease-out'
                            }`}
                        >
                            <span className="material-symbols-outlined text-white text-2xl font-bold">
                                arrow_forward
                            </span>
                        </div>
                    </div>
                )}
            </div>

            {/* Separate Calming Breathing & Live Acceptance Pop-Up Modal */}
            <CalmingModal
                isOpen={showCalmingModal}
                onClose={() => setShowCalmingModal(false)}
                onOpenDetails={() => setShowModal(true)}
                request={request}
                isAccepted={isFacilityAcceptedAndDispatched}
            />

            {/* SOS Countdown & Details Modal */}
            {showModal && (
                <div className="bg-black/60 fixed inset-0 z-50 flex justify-center items-center p-4">
                    <div className="bg-zinc-900 p-5 rounded-4xl w-full max-w-md border border-zinc-700 flex flex-col items-center justify-between gap-4 max-h-[90vh] overflow-y-auto">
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
                                            onChange={(e) => handleIncidentTypeChange(e.target.value)}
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
                                            onChange={(e) => handlePriorityChange(e.target.value)}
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

                                {/* Official Response Facility shown ONLY once the facility accepts & dispatches */}
                                {isFacilityAcceptedAndDispatched ? (
                                    <div className="w-full p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-left text-xs space-y-0.5">
                                        <div className="flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                                            <span className="text-[10px] uppercase tracking-wider font-bold text-emerald-300">
                                                Assigned Response Facility (Dispatched)
                                            </span>
                                        </div>
                                        <p className="font-bold text-white text-sm">
                                            {request.assigned_facility.name}
                                        </p>
                                        {request.assigned_facility.contact_number && (
                                            <p className="text-zinc-300 text-[11px]">
                                                Hotline: {request.assigned_facility.contact_number}
                                            </p>
                                        )}
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowModal(false);
                                            setShowCalmingModal(true);
                                        }}
                                        className="w-full p-2.5 rounded-xl bg-teal-500/15 hover:bg-teal-500/25 border border-teal-500/40 text-center text-xs text-teal-200 font-semibold cursor-pointer transition-colors"
                                    >
                                        Awaiting Response Unit Acceptance — Open Breathing Guide
                                    </button>
                                )}

                                <div className="w-full grid grid-cols-2 gap-2 text-left mt-1">
                                    <div className="flex flex-col gap-1">
                                        <label className="text-[11px] text-zinc-400">Emergency Type</label>
                                        <select
                                            value={selectedIncidentType}
                                            onChange={(e) => handleIncidentTypeChange(e.target.value)}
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
                                            onChange={(e) => handlePriorityChange(e.target.value)}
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