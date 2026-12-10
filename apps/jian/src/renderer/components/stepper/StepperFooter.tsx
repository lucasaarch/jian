import { ArrowLeft, ArrowRight, LoaderCircle } from 'lucide-react';
import type { ButtonHTMLAttributes } from 'react';
import { Button } from '../ui/Button';

interface StepperFooterProps {
  completed: boolean;
  centeredFooter: boolean;
  busy: boolean;
  error: string;
  nextDisabled: boolean;
  backLabel: string;
  nextLabel: string;
  footerClassName: string;
  backButtonProps: ButtonHTMLAttributes<HTMLButtonElement>;
  nextButtonProps: ButtonHTMLAttributes<HTMLButtonElement>;
  onBack?: () => void;
  onNext: () => Promise<void>;
}

const FOOTER_CLASS = 'flex items-center justify-center gap-3 pt-5';

export function StepperFooter({
  completed,
  centeredFooter,
  busy,
  error,
  nextDisabled,
  backLabel,
  nextLabel,
  footerClassName,
  backButtonProps,
  nextButtonProps,
  onBack,
  onNext,
}: StepperFooterProps) {
  const {
    className: backClassName = '',
    onClick: onBackClick,
    disabled: backDisabled = false,
    ...backRest
  } = backButtonProps;
  const {
    className: nextClassName = '',
    onClick: onNextClick,
    disabled: buttonNextDisabled = false,
    ...nextRest
  } = nextButtonProps;

  return (
    <div
      className={`grid transition-[grid-template-rows,opacity] duration-500 motion-reduce:transition-none ${completed ? 'pointer-events-none grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr]'}`}
      aria-hidden={completed || undefined}
    >
      <div className={`min-h-0 ${completed ? 'overflow-hidden' : ''}`}>
        <footer
          className={`${centeredFooter ? 'grid grid-cols-[1fr_auto_1fr] items-center gap-3 pt-5' : FOOTER_CLASS} ${footerClassName}`.trim()}
        >
          {onBack ? (
            <Button
              type="button"
              variant="ghost"
              {...backRest}
              className={`${centeredFooter ? 'col-start-1' : ''} ${backClassName}`.trim()}
              disabled={busy || backDisabled}
              tabIndex={completed ? -1 : backRest.tabIndex}
              onClick={(event) => {
                onBackClick?.(event);
                if (event.defaultPrevented) return;
                onBack();
              }}
            >
              <ArrowLeft size={16} aria-hidden="true" />
              <span>{backLabel}</span>
            </Button>
          ) : null}
          <div className={`${centeredFooter ? 'col-start-2' : ''} grid justify-items-center gap-1`}>
            {error ? (
              <p role="alert" className="text-xs text-bad">
                {error}
              </p>
            ) : null}
            <Button
              type="button"
              variant="primary"
              {...nextRest}
              className={`${nextClassName}`.trim()}
              disabled={nextDisabled || busy || buttonNextDisabled}
              tabIndex={completed ? -1 : nextRest.tabIndex}
              onClick={(event) => {
                onNextClick?.(event);
                if (!event.defaultPrevented) void onNext();
              }}
            >
              {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : null}
              <span>{nextLabel}</span>
              {!busy ? <ArrowRight size={16} aria-hidden="true" /> : null}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}
