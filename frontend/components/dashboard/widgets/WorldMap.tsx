'use client';

import { useRef, useState, useMemo } from 'react';
import { cn } from '@/lib/utils';

export interface MapCountry {
  code: string;
  name: string;
  clicks: number;
  percentage: number;
  /** Where a click from this country was located, for countries without a hand-placed position */
  latitude?: number | null;
  longitude?: number | null;
}

interface WorldMapProps {
  data: MapCountry[];
  className?: string;
}

const MAP_WIDTH = 800;
const MAP_HEIGHT = 500;

// Hand-placed positions on the drawing (simplified centroids)
const countryCoordinates: Record<string, { x: number; y: number }> = {
  US: { x: 120, y: 180 },
  CA: { x: 130, y: 120 },
  MX: { x: 110, y: 220 },
  BR: { x: 200, y: 320 },
  AR: { x: 180, y: 400 },
  GB: { x: 350, y: 140 },
  DE: { x: 380, y: 150 },
  FR: { x: 360, y: 165 },
  ES: { x: 340, y: 190 },
  IT: { x: 385, y: 180 },
  NL: { x: 370, y: 140 },
  BE: { x: 368, y: 150 },
  PL: { x: 400, y: 145 },
  UA: { x: 430, y: 150 },
  RU: { x: 500, y: 120 },
  CN: { x: 600, y: 200 },
  JP: { x: 680, y: 200 },
  KR: { x: 660, y: 195 },
  IN: { x: 540, y: 240 },
  AU: { x: 680, y: 380 },
  NZ: { x: 750, y: 420 },
  ZA: { x: 420, y: 380 },
  NG: { x: 380, y: 280 },
  EG: { x: 420, y: 230 },
  AE: { x: 480, y: 235 },
  SA: { x: 460, y: 240 },
  ID: { x: 620, y: 310 },
  PH: { x: 650, y: 275 },
  TH: { x: 590, y: 270 },
  VN: { x: 600, y: 265 },
  SG: { x: 600, y: 300 },
  MY: { x: 595, y: 295 },
  PK: { x: 515, y: 220 },
  BD: { x: 555, y: 235 },
  TR: { x: 430, y: 190 },
  IL: { x: 435, y: 210 },
  SE: { x: 390, y: 110 },
  NO: { x: 375, y: 100 },
  FI: { x: 410, y: 100 },
  DK: { x: 378, y: 128 },
  AT: { x: 390, y: 165 },
  CH: { x: 375, y: 165 },
  PT: { x: 330, y: 190 },
  IE: { x: 335, y: 140 },
  GR: { x: 410, y: 195 },
  CZ: { x: 390, y: 155 },
  RO: { x: 415, y: 170 },
  HU: { x: 400, y: 165 },
};

/**
 * Where a country goes on the drawing, or null when that cannot be told.
 * Outside the hand-placed positions the drawing is close to an equirectangular
 * projection, so a latitude and longitude land near the right spot.
 */
export function mapPosition(country: MapCountry): { x: number; y: number } | null {
  const placed = countryCoordinates[country.code];
  if (placed) return placed;

  const { latitude, longitude } = country;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;

  const margin = 12;
  const within = (value: number, size: number) => Math.min(size - margin, Math.max(margin, value));
  return {
    x: within(355 + 2.36 * longitude, MAP_WIDTH),
    y: within(294 - 2.857 * latitude, MAP_HEIGHT),
  };
}

const clicksText = (country: MapCountry) =>
  `${country.clicks.toLocaleString('en-US')} ${country.clicks === 1 ? 'click' : 'clicks'} (${country.percentage.toFixed(1)}%)`;

const legend = [
  { label: 'Low', dot: 'bg-green-500' },
  { label: 'Medium', dot: 'bg-yellow-500' },
  { label: 'High', dot: 'bg-orange-500' },
  { label: 'Very High', dot: 'bg-red-500' },
];

/**
 * A schematic world map with one marker per country, sized and coloured by its
 * share of the busiest country's clicks. Hovering is its only interaction, so
 * show the same figures as text next to it.
 */
export function WorldMap({ data, className }: WorldMapProps) {
  const [hoveredCountry, setHoveredCountry] = useState<MapCountry | null>(null);
  const [tooltipPosition, setTooltipPosition] = useState({ x: 0, y: 0 });
  const containerRef = useRef<HTMLDivElement>(null);

  const maxClicks = useMemo(() => {
    if (!data.length) return 1;
    return Math.max(...data.map(d => d.clicks));
  }, [data]);

  const getCircleSize = (clicks: number) => {
    const minSize = 6;
    const maxSize = 24;
    const ratio = clicks / maxClicks;
    return minSize + (maxSize - minSize) * Math.sqrt(ratio);
  };

  const getCircleColor = (clicks: number) => {
    const ratio = clicks / maxClicks;
    if (ratio > 0.7) return '#ef4444'; // red
    if (ratio > 0.4) return '#f97316'; // orange
    if (ratio > 0.2) return '#eab308'; // yellow
    return '#22c55e'; // green
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      setTooltipPosition({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });
    }
  };

  return (
    <div className={className}>
      <div
        ref={containerRef}
        className="relative aspect-[8/5] w-full overflow-hidden rounded-lg bg-muted/30"
      >
        {/* SVG World Map Outline (simplified) */}
        <svg
          viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
          className="absolute inset-0 w-full h-full"
          style={{ opacity: 0.3 }}
          aria-hidden="true"
        >
          {/* Simplified continent outlines */}
          <path
            d="M50,100 Q150,80 250,150 L200,300 Q100,250 50,200 Z"
            fill="currentColor"
            className="text-muted-foreground/20"
          />
          <path
            d="M150,280 Q180,250 220,280 L250,450 Q180,480 140,400 Z"
            fill="currentColor"
            className="text-muted-foreground/20"
          />
          <path
            d="M300,100 Q450,80 500,150 L480,220 Q380,240 320,180 Z"
            fill="currentColor"
            className="text-muted-foreground/20"
          />
          <path
            d="M350,220 Q450,200 480,280 L450,400 Q380,420 350,350 Z"
            fill="currentColor"
            className="text-muted-foreground/20"
          />
          <path
            d="M480,100 Q650,50 750,150 L700,300 Q550,350 480,250 Z"
            fill="currentColor"
            className="text-muted-foreground/20"
          />
          <path
            d="M620,320 Q700,300 750,350 L730,450 Q650,480 620,400 Z"
            fill="currentColor"
            className="text-muted-foreground/20"
          />
        </svg>

        {/* Country markers */}
        <svg
          viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
          className="absolute inset-0 w-full h-full"
          role="img"
          aria-label="Map of clicks by country"
        >
          {data.map((country) => {
            const coords = mapPosition(country);
            if (!coords) return null;

            const size = getCircleSize(country.clicks);
            const color = getCircleColor(country.clicks);

            return (
              <g
                key={country.code}
                onMouseEnter={() => setHoveredCountry(country)}
                onMouseLeave={() => setHoveredCountry(null)}
                onMouseMove={handleMouseMove}
                className="cursor-pointer transition-transform hover:scale-110"
                style={{ transformOrigin: `${coords.x}px ${coords.y}px` }}
              >
                <title>{`${country.name}: ${clicksText(country)}`}</title>
                {/* Outer glow */}
                <circle
                  cx={coords.x}
                  cy={coords.y}
                  r={size + 4}
                  fill={color}
                  opacity={0.2}
                />
                {/* Main circle */}
                <circle
                  cx={coords.x}
                  cy={coords.y}
                  r={size}
                  fill={color}
                  opacity={0.8}
                />
                {/* Inner highlight */}
                <circle
                  cx={coords.x - size * 0.2}
                  cy={coords.y - size * 0.2}
                  r={size * 0.3}
                  fill="white"
                  opacity={0.3}
                />
              </g>
            );
          })}
        </svg>

        {/* Tooltip */}
        {hoveredCountry && (
          <div
            aria-hidden="true"
            className="absolute z-50 bg-popover text-popover-foreground px-3 py-2 rounded-lg shadow-lg text-sm pointer-events-none"
            style={{
              left: tooltipPosition.x + 10,
              top: tooltipPosition.y - 40,
              transform: 'translateX(-50%)',
            }}
          >
            <div className="font-semibold">{hoveredCountry.name}</div>
            <div className="text-muted-foreground">{clicksText(hoveredCountry)}</div>
          </div>
        )}
      </div>

      {/* Legend */}
      <ul
        aria-label="Marker colours, by clicks compared with the busiest country"
        className="mt-4 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm"
      >
        {legend.map(({ label, dot }) => (
          <li key={label} className="flex items-center gap-2">
            <span aria-hidden="true" className={cn('h-3 w-3 rounded-full', dot)} />
            <span className="text-muted-foreground">{label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default WorldMap;
