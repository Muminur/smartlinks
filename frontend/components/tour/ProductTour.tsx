'use client';

import React from 'react';
import Joyride, { CallBackProps, STATUS, ACTIONS, EVENTS } from 'react-joyride';
import { useTour } from '@/hooks/useTour';
import { dashboardTourSteps } from './tourSteps';
import { useUIStore } from '@/stores/ui-store';

export function ProductTour() {
  const { runTour, setRunTour, completeTour } = useTour();
  const { theme } = useUIStore();

  const handleJoyrideCallback = (data: CallBackProps) => {
    const { status, type, action } = data;

    // Tour finished or skipped
    if (
      ([STATUS.FINISHED, STATUS.SKIPPED] as string[]).includes(status) ||
      (type === EVENTS.STEP_AFTER && action === ACTIONS.CLOSE)
    ) {
      completeTour();
    }
  };

  // Define custom styles based on theme
  const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  const customStyles = {
    options: {
      arrowColor: isDark ? '#1f2937' : '#ffffff',
      backgroundColor: isDark ? '#1f2937' : '#ffffff',
      overlayColor: isDark ? 'rgba(0, 0, 0, 0.7)' : 'rgba(0, 0, 0, 0.5)',
      primaryColor: 'hsl(var(--primary))',
      textColor: isDark ? '#f3f4f6' : '#111827',
      zIndex: 1000,
    },
    tooltip: {
      borderRadius: 8,
      padding: 20,
      fontSize: 14,
    },
    tooltipContainer: {
      textAlign: 'left' as const,
    },
    tooltipTitle: {
      fontSize: 18,
      fontWeight: 600,
      marginBottom: 8,
      color: isDark ? '#f3f4f6' : '#111827',
    },
    tooltipContent: {
      padding: '12px 0',
      color: isDark ? '#d1d5db' : '#4b5563',
      lineHeight: 1.6,
    },
    buttonNext: {
      backgroundColor: 'hsl(var(--primary))',
      borderRadius: 6,
      padding: '8px 16px',
      fontSize: 14,
      fontWeight: 500,
      border: 'none',
      outline: 'none',
    },
    buttonBack: {
      marginRight: 10,
      color: isDark ? '#9ca3af' : '#6b7280',
      fontSize: 14,
      fontWeight: 500,
      border: 'none',
      outline: 'none',
    },
    buttonSkip: {
      color: isDark ? '#9ca3af' : '#6b7280',
      fontSize: 14,
      fontWeight: 500,
      border: 'none',
      outline: 'none',
    },
    buttonClose: {
      width: 14,
      height: 14,
      padding: 0,
    },
    beacon: {
      backgroundColor: 'hsl(var(--primary))',
      width: 36,
      height: 36,
    },
    beaconInner: {
      backgroundColor: 'hsl(var(--primary))',
    },
  };

  return (
    <Joyride
      steps={dashboardTourSteps}
      run={runTour}
      continuous
      showProgress
      showSkipButton
      scrollToFirstStep
      disableScrolling={false}
      callback={handleJoyrideCallback}
      styles={customStyles}
      locale={{
        back: 'Back',
        close: 'Close',
        last: 'Finish',
        next: 'Next',
        skip: 'Skip Tour',
      }}
      floaterProps={{
        disableAnimation: false,
        styles: {
          floater: {
            filter: 'drop-shadow(0 10px 20px rgba(0, 0, 0, 0.2))',
          },
        },
      }}
    />
  );
}
