import './StepIndicator.css';

interface StepIndicatorProps {
  /** Step labels, in order. */
  steps: string[];
  /** Zero-based index of the step currently active. */
  currentStep: number;
}

type StepStatus = 'done' | 'current' | 'upcoming';

function CheckIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M2.3 6.3l2.4 2.4L9.7 3.4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Purely presentational step indicator for multi-step admin flows (Screens.md
 * Screen 11 — "Add a Drive to the pool" names three steps with a step
 * indicator at the top). The owning page decides which step is current;
 * there is no navigation or click handling here.
 */
export function StepIndicator({ steps, currentStep }: StepIndicatorProps) {
  return (
    <ol className="pv-steps" aria-label="Progress">
      {steps.map((label, index) => {
        const status: StepStatus = index < currentStep ? 'done' : index === currentStep ? 'current' : 'upcoming';
        return (
          <li
            key={`${index}-${label}`}
            className={`pv-steps__item pv-steps__item--${status}`}
            aria-current={status === 'current' ? 'step' : undefined}
          >
            <span className="pv-steps__marker">
              {status === 'done' ? (
                <>
                  <CheckIcon />
                  <span className="pv-visually-hidden">Done</span>
                </>
              ) : (
                index + 1
              )}
            </span>
            <span className="pv-steps__label">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
