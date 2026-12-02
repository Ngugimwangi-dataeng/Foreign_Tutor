import React, { useEffect, useState } from 'react';
import { Course, PaymentMethod, PlanType, UserProfile } from '../types';
import { playAudioChime } from '../utils/audio';
import {
  X,
  Smartphone,
  CreditCard,
  CheckCircle2,
  Lock,
  Loader2,
  ExternalLink,
} from 'lucide-react';

interface CheckoutModalProps {
  course: Course;
  currentUser: UserProfile;
  onClose: () => void;
  onCompleteEnrollment: (params: {
    course: Course;
    planType: PlanType;
    amountKes: number;
    paymentMethod: PaymentMethod;
    transactionRef: string;
    enrollmentId: string;
    expiresAt: string | null;
  }) => void;
}

const PENDING_REF_KEY = 'lugha_paystack_pending_ref';

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  course,
  currentUser,
  onClose,
  onCompleteEnrollment,
}: CheckoutModalProps) => {
  const [planType, setPlanType] = useState<PlanType>('monthly_pass');
  const [method, setMethod] = useState<PaymentMethod>('mpesa');
  const [processing, setProcessing] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [paystackRef, setPaystackRef] = useState<string>('');
  const [authUrl, setAuthUrl] = useState<string>('');
  const [receiptRef, setReceiptRef] = useState<string | null>(null);
  const [receiptAmountKes, setReceiptAmountKes] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const amountKes =
    planType === 'monthly_pass' ? course.monthlyPassPriceKes : course.perSessionPriceKes;
  const fullMonthBase = course.perSessionPriceKes * 8;
  const discountPct = Math.max(
    15,
    Math.round(((fullMonthBase - course.monthlyPassPriceKes) / fullMonthBase) * 100)
  );

  useEffect(() => {
    const savedRef = sessionStorage.getItem(PENDING_REF_KEY);
    if (savedRef) {
      setPaystackRef(savedRef);
    }
  }, []);

  const handlePay = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    setProcessing(true);
    playAudioChime('stk_prompt');

    try {
      const res = await fetch('/api/paystack/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: currentUser.email,
          courseId: course.id,
          planType,
          paymentMethod: method,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data?.authorization_url || !data?.reference) {
        throw new Error(data?.error || 'Failed to initialize Paystack checkout.');
      }

      sessionStorage.setItem(PENDING_REF_KEY, data.reference);
      setPaystackRef(data.reference);
      setAuthUrl(data.authorization_url);
      window.open(data.authorization_url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setProcessing(false);
    }
  };

  const handleVerifyPaystack = async () => {
    const refToCheck = (paystackRef || sessionStorage.getItem(PENDING_REF_KEY) || '').trim();
    if (!refToCheck) {
      setErrorMsg('Click "Pay via Paystack" first to generate a payment reference.');
      return;
    }

    setErrorMsg(null);
    setVerifying(true);

    try {
      const res = await fetch('/api/paystack/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference: refToCheck }),
      });
      const data = await res.json();

      if (!res.ok || data?.status !== 'success') {
        throw new Error(
          data?.gateway_response ||
            data?.error ||
            'Payment is still pending. Complete M-Pesa or Visa on Paystack, then verify.'
        );
      }

      const verifiedEnrollment = data.enrollment as
        | Record<string, unknown>
        | undefined;
      const verifiedCourseId = String(verifiedEnrollment?.course_id ?? '');
      const verifiedPlan = verifiedEnrollment?.plan_type;
      const verifiedMethod = data.payment_method;
      const verifiedEnrollmentId = String(verifiedEnrollment?.id ?? '');
      const verifiedExpiresAt = verifiedEnrollment?.expires_at;
      if (
        !verifiedEnrollment ||
        !verifiedEnrollmentId ||
        verifiedCourseId !== course.id ||
        (verifiedPlan !== 'monthly_pass' && verifiedPlan !== 'per_session') ||
        (verifiedMethod !== 'mpesa' && verifiedMethod !== 'visa') ||
        !Number.isFinite(Number(data.amount_kes)) ||
        (verifiedPlan === 'monthly_pass' && typeof verifiedExpiresAt !== 'string')
      ) {
        throw new Error('The verified payment does not match this course checkout.');
      }

      sessionStorage.removeItem(PENDING_REF_KEY);
      const verifiedRef: string = data.reference || refToCheck;

      setPlanType(verifiedPlan);
      setMethod(verifiedMethod);
      setReceiptAmountKes(Number(data.amount_kes));
      setReceiptRef(verifiedRef);
      playAudioChime('success');
      onCompleteEnrollment({
        course,
        planType: verifiedPlan,
        amountKes: Number(data.amount_kes),
        paymentMethod: verifiedMethod,
        transactionRef: verifiedRef,
        enrollmentId: verifiedEnrollmentId,
        expiresAt:
          typeof verifiedExpiresAt === 'string'
            ? verifiedExpiresAt
            : null,
      });
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 backdrop-blur-xs">
      <div className="bg-white border border-[#E5E3DC] rounded-2xl shadow-xl max-w-lg w-full overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-6 py-5 border-b border-[#E5E3DC] flex items-center justify-between">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0F6B4B]">
              <Lock className="w-3.5 h-3.5" />
              <span>Paystack Secure Checkout · Enroll Before Class</span>
            </div>
            <h2 className="font-display text-xl font-semibold text-[#18181B] mt-0.5">
              {course.languageName} · {course.audience === 'adult' ? 'Adult 3-Hr' : 'Children 1-Hr'}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close checkout"
            className="w-8 h-8 rounded-lg bg-[#F3F2EE] text-[#52525B] hover:text-[#18181B] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          {receiptRef ? (
            <div className="text-center py-4 space-y-4">
              <div className="w-12 h-12 rounded-full bg-[#0F6B4B]/10 text-[#0F6B4B] flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <h3 className="font-display text-2xl font-semibold text-[#18181B]">
                Enrollment Confirmed
              </h3>
              <p className="text-xs text-[#52525B] max-w-sm mx-auto leading-relaxed">
                {planType === 'monthly_pass'
                  ? `Your 30-day pass for ${course.languageName} is active. It covers this course only; renew manually before it expires.`
                  : 'Your single-session pass is active. You can launch the Jitsi classroom and download this session’s PDF and audio materials.'}
              </p>
              <div className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC] text-left text-xs font-mono space-y-1">
                <div>Paystack Ref: {receiptRef}</div>
                <div>Method: {method === 'mpesa' ? 'M-Pesa (Paystack)' : 'Visa / Card (Paystack)'}</div>
                <div>Amount: KES {(receiptAmountKes ?? amountKes).toLocaleString()}</div>
              </div>
              <button
                onClick={onClose}
                className="w-full py-3 bg-[#0F6B4B] hover:bg-[#0B533A] text-white text-xs font-semibold rounded-xl cursor-pointer"
              >
                Go to My Enrollment Area
              </button>
            </div>
          ) : (
            <form onSubmit={handlePay} className="space-y-5">
              {/* Plan Selection */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-[#18181B]">
                  1. Select Enrollment Plan
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setPlanType('per_session')}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                      planType === 'per_session'
                        ? 'border-[#0F6B4B] bg-[#0F6B4B]/5 ring-1 ring-[#0F6B4B]'
                        : 'border-[#E5E3DC] hover:border-[#A1A1AA]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[#18181B]">Pay Per Session</div>
                    <div className="font-mono text-base font-semibold text-[#18181B] tabular-nums mt-1">
                      KES {course.perSessionPriceKes.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-[#71717A] mt-1">
                      Single {course.sessionDurationMinutes === 180 ? '3-hour' : '1-hour'} live class access
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPlanType('monthly_pass')}
                    className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                      planType === 'monthly_pass'
                        ? 'border-[#0F6B4B] bg-[#0F6B4B]/5 ring-1 ring-[#0F6B4B]'
                        : 'border-[#E5E3DC] hover:border-[#A1A1AA]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[#0F6B4B]">30-Day Course Pass</span>
                      <span className="text-[11px] font-semibold text-[#B45309]">Save {discountPct}%</span>
                    </div>
                    <div className="font-mono text-base font-semibold text-[#0F6B4B] tabular-nums mt-1">
                      KES {course.monthlyPassPriceKes.toLocaleString()}
                    </div>
                    <div className="text-[11px] text-[#52525B] mt-1">
                      Classes and materials for this course; renew manually
                    </div>
                  </button>
                </div>
              </div>

              {/* Payment Gateway */}
              <div className="space-y-2">
                <label className="text-xs font-semibold text-[#18181B]">
                  2. Preferred Paystack Channel
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setMethod('mpesa')}
                    className={`p-3 rounded-xl border text-left flex items-center gap-2.5 cursor-pointer ${
                      method === 'mpesa'
                        ? 'border-[#0F6B4B] bg-[#0F6B4B]/5 ring-1 ring-[#0F6B4B]'
                        : 'border-[#E5E3DC]'
                    }`}
                  >
                    <Smartphone className="w-4 h-4 text-[#0F6B4B] shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-[#18181B]">M-Pesa</div>
                      <div className="text-[11px] text-[#71717A]">Mobile Money (Kenya)</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setMethod('visa')}
                    className={`p-3 rounded-xl border text-left flex items-center gap-2.5 cursor-pointer ${
                      method === 'visa'
                        ? 'border-[#0F6B4B] bg-[#0F6B4B]/5 ring-1 ring-[#0F6B4B]'
                        : 'border-[#E5E3DC]'
                    }`}
                  >
                    <CreditCard className="w-4 h-4 text-[#18181B] shrink-0" />
                    <div>
                      <div className="text-xs font-semibold text-[#18181B]">Visa / Card</div>
                      <div className="text-[11px] text-[#71717A]">International & Local</div>
                    </div>
                  </button>
                </div>
              </div>

              {method === 'mpesa' ? (
                <div className="p-3.5 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC] text-xs text-[#52525B]">
                  Enter your M-Pesa number securely on Paystack’s checkout page.
                </div>
              ) : (
                <div className="p-3.5 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC] text-xs text-[#52525B]">
                  Card details are entered securely on Paystack’s encrypted checkout page for{' '}
                  <span className="font-semibold text-[#18181B]">{currentUser.email}</span>.
                </div>
              )}

              {errorMsg && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                  {errorMsg}
                </div>
              )}

              <button
                type="submit"
                disabled={processing}
                className="w-full py-3 px-4 bg-[#0F6B4B] hover:bg-[#0B533A] text-white text-xs font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 cursor-pointer"
              >
                {processing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Opening Paystack...</span>
                  </>
                ) : (
                  <span>
                    Pay KES {amountKes.toLocaleString()} (~${Math.round(amountKes / 130)} USD) via Paystack
                  </span>
                )}
              </button>

              {(paystackRef || authUrl) && (
                <div className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC] space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#52525B]">Paystack Ref:</span>
                    <span className="font-mono font-semibold text-[#18181B]">{paystackRef}</span>
                  </div>

                  {authUrl && (
                    <a
                      href={authUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full py-2 px-3 rounded-lg border border-[#0F6B4B] text-[#0F6B4B] font-semibold flex items-center justify-center gap-1.5"
                    >
                      <span>Reopen Paystack Checkout</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={handleVerifyPaystack}
                    disabled={verifying}
                    className="w-full py-2.5 bg-[#18181B] hover:bg-[#27272A] text-white font-semibold rounded-xl flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {verifying ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Verifying with Paystack...</span>
                      </>
                    ) : (
                      <span>I Have Paid — Verify &amp; Complete Enrollment</span>
                    )}
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
};