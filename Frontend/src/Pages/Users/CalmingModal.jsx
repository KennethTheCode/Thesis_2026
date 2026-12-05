import React, { useEffect, useState } from 'react';

const BREATH_PHASES = [
    {
        label: 'Breathe In Slowly',
        shortLabel: 'Inhale',
        duration: 4,
        scale: 1.26,
        hint: 'Inhale gently through your nose...',
    },
    {
        label: 'Hold Gently',
        shortLabel: 'Hold',
        duration: 4,
        scale: 1.26,
        hint: 'Keep your shoulders relaxed...',
    },
    {
        label: 'Breathe Out Slowly',
        shortLabel: 'Exhale',
        duration: 4,
        scale: 0.85,
        hint: 'Exhale softly through your mouth...',
    },
    {
        label: 'Rest & Ground',
        shortLabel: 'Rest',
        duration: 2,
        scale: 0.85,
        hint: 'Stay where you are safe; help is being coordinated.',
    },
];

const REASSURANCE_TIPS = [
    'Your live GPS coordinates have been shared with Biñan Command Center.',
    'Stay in a safe, visible spot if you are able to do so.',
    'Keep your phone nearby — responders may reach out to your number.',
    'Focus on slow, steady breaths while a response unit is dispatched.',
];

export default function CalmingModal({
    isOpen,
    onClose,
    onOpenDetails,
    request,
    isAccepted,
}) {
    const [phaseIndex, setPhaseIndex] = useState(0);
    const [secondsLeft, setSecondsLeft] = useState(BREATH_PHASES[0].duration);
    const [tipIndex, setTipIndex] = useState(0);

    useEffect(() => {
        if (!isOpen || isAccepted) return undefined;

        setPhaseIndex(0);
        setSecondsLeft(BREATH_PHASES[0].duration);

        const breathTimer = setInterval(() => {
            setSecondsLeft((prev) => {
                if (prev > 1) return prev - 1;
                setPhaseIndex((idx) => {
                    const nextIdx = (idx + 1) % BREATH_PHASES.length;
                    setSecondsLeft(BREATH_PHASES[nextIdx].duration);
                    return nextIdx;
                });
                return prev;
            });
        }, 1000);

        const tipTimer = setInterval(() => {
            setTipIndex((prev) => (prev + 1) % REASSURANCE_TIPS.length);
        }, 7000);

        return () => {
            clearInterval(breathTimer);
            clearInterval(tipTimer);
        };
    }, [isOpen, isAccepted]);

    if (!isOpen || !request) return null;

    const currentPhase = BREATH_PHASES[phaseIndex];
    const facility = request.assigned_facility;

    return (
        <div
            onClick={onClose}
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 transition-opacity"
        >
            <div
                onClick={(e) => e.stopPropagation()}
                className="w-full max-w-md rounded-4xl bg-zinc-900 border border-zinc-700 p-6 text-white shadow-2xl flex flex-col items-center text-center gap-4"
            >
                {/* Header */}
                <div className="w-full flex items-center justify-between">
                    <span className="text-[11px] font-mono text-zinc-400">
                        {request.ticketNumber || request.referenceNo}
                    </span>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close modal"
                        className="text-zinc-400 hover:text-white cursor-pointer p-1 rounded-lg hover:bg-zinc-800 transition-colors"
                    >
                        <span className="material-symbols-outlined text-lg">close</span>
                    </button>
                </div>

                {isAccepted && facility ? (
                    /* Automatically transitions here the instant the facility accepts & dispatches */
                    <div className="w-full flex flex-col items-center gap-4 py-1 animate-fadeIn">
                        <div className="relative w-20 h-20 rounded-full bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center">
                            <span className="absolute inset-0 rounded-full bg-emerald-400/20 animate-ping" />
                            <span className="material-symbols-outlined text-emerald-400 text-4xl">
                                check_circle
                            </span>
                        </div>

                        <div className="space-y-1">
                            <span className="inline-block px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[10px] font-bold uppercase tracking-wider">
                                Response Unit Dispatched
                            </span>
                            <h2 className="text-xl font-bold text-white">
                                Help Is On The Way
                            </h2>
                            <p className="text-xs text-zinc-300">
                                Your emergency ticket has been accepted and dispatched.
                            </p>
                        </div>

                        <div className="w-full p-4 rounded-2xl bg-emerald-950/40 border border-emerald-500/40 text-left space-y-1.5">
                            <span className="text-[10px] uppercase tracking-wider font-bold text-emerald-300 block">
                                Assigned Response Facility
                            </span>
                            <p className="text-base font-bold text-white">
                                {facility.name}
                            </p>
                            {facility.barangay && (
                                <p className="text-xs text-zinc-300">
                                    Location: {facility.barangay}
                                </p>
                            )}
                            {facility.contact_number && (
                                <p className="text-xs text-emerald-200 font-medium">
                                    Hotline: {facility.contact_number}
                                </p>
                            )}
                        </div>

                        <div className="w-full flex flex-col sm:flex-row gap-2 pt-1">
                            <button
                                type="button"
                                onClick={onClose}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer"
                            >
                                Track Live Route on Map
                            </button>
                            {onOpenDetails && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        onOpenDetails();
                                    }}
                                    className="py-2.5 px-4 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 text-xs font-semibold transition-colors cursor-pointer"
                                >
                                    SOS Details
                                </button>
                            )}
                        </div>
                    </div>
                ) : (
                    /* Guided Calming Box-Breathing Pop-Up while waiting for facility acceptance */
                    <div className="w-full flex flex-col items-center gap-4">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-teal-300 bg-teal-500/10 border border-teal-500/30 px-3 py-1 rounded-full">
                            <span className="w-2 h-2 rounded-full bg-teal-400 animate-ping" />
                            <span>Awaiting Response Unit Acceptance</span>
                        </div>

                        <div className="space-y-1">
                            <h2 className="text-lg font-bold text-white">
                                Stay Calm, Help Is Being Dispatched
                            </h2>
                            <p className="text-xs text-zinc-400">
                                Follow the breathing circle below while we connect you to responders.
                            </p>
                        </div>

                        {/* Guided Box-Breathing Orb */}
                        <div className="relative w-36 h-36 flex items-center justify-center my-2">
                            <div
                                className="absolute inset-2 rounded-full bg-teal-400/15 border border-teal-400/30 transition-transform ease-in-out"
                                style={{
                                    transform: `scale(${currentPhase.scale})`,
                                    transitionDuration: `${currentPhase.duration * 900}ms`,
                                }}
                            />
                            <div
                                className="absolute inset-6 rounded-full bg-sky-400/20 transition-transform ease-in-out"
                                style={{
                                    transform: `scale(${currentPhase.scale * 0.94})`,
                                    transitionDuration: `${currentPhase.duration * 900}ms`,
                                }}
                            />
                            <div
                                className="relative w-20 h-20 rounded-full bg-gradient-to-br from-teal-400 to-sky-500 shadow-lg shadow-teal-500/30 flex flex-col items-center justify-center text-zinc-950 transition-transform ease-in-out"
                                style={{
                                    transform: `scale(${0.88 + (currentPhase.scale - 0.85) * 0.45})`,
                                    transitionDuration: `${currentPhase.duration * 900}ms`,
                                }}
                            >
                                <span className="text-xl font-extrabold leading-none">
                                    {secondsLeft}s
                                </span>
                                <span className="text-[10px] font-bold uppercase tracking-tight mt-0.5">
                                    {currentPhase.shortLabel}
                                </span>
                            </div>
                        </div>

                        <div className="space-y-0.5">
                            <p className="text-base font-bold text-teal-200">
                                {currentPhase.label}
                            </p>
                            <p className="text-xs text-zinc-300">{currentPhase.hint}</p>
                        </div>

                        <p className="text-[11px] text-sky-200/90 bg-zinc-800/80 border border-zinc-700 rounded-xl px-3.5 py-2.5 w-full">
                            {REASSURANCE_TIPS[tipIndex]}
                        </p>

                        <div className="w-full flex items-center gap-2 pt-1">
                            <button
                                type="button"
                                onClick={onClose}
                                className="flex-1 py-2.5 px-4 rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-semibold text-zinc-200 transition-colors cursor-pointer"
                            >
                                Minimize to Map
                            </button>
                            {onOpenDetails && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        onOpenDetails();
                                    }}
                                    className="flex-1 py-2.5 px-4 rounded-xl bg-teal-600/20 hover:bg-teal-600/30 border border-teal-500/40 text-xs font-bold text-teal-200 transition-colors cursor-pointer"
                                >
                                    Edit SOS / Voice Note
                                </button>
                            )}
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}