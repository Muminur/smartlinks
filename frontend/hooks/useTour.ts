'use client';
import { useState, useEffect, useCallback } from 'react';

const TOUR_STORAGE_KEY = 'shortlinks-tour-completed';

export function useTour() {
  const [runTour, setRunTour] = useState(false);
  const [isFirstVisit, setIsFirstVisit] = useState(false);

  useEffect(() => {
    const tourCompleted = localStorage.getItem(TOUR_STORAGE_KEY);
    if (!tourCompleted) {
      setIsFirstVisit(true);
      // Auto-start tour after 1 second for first-time users
      const timer = setTimeout(() => setRunTour(true), 1000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, []);

  const startTour = useCallback(() => {
    setRunTour(true);
  }, []);

  const completeTour = useCallback(() => {
    localStorage.setItem(TOUR_STORAGE_KEY, 'true');
    setRunTour(false);
    setIsFirstVisit(false);
  }, []);

  const resetTour = useCallback(() => {
    localStorage.removeItem(TOUR_STORAGE_KEY);
    setIsFirstVisit(true);
  }, []);

  return { runTour, setRunTour, isFirstVisit, startTour, completeTour, resetTour };
}
