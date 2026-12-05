import React from "react";

interface IconProps extends React.SVGAttributes<SVGSVGElement> {
  className?: string;
}

/** PostgreSQL elephant logo (simplified) */
export const PostgreSQLIcon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <path d="M12 2C7.58 2 4 5.58 4 10c0 2.05.78 3.92 2.05 5.33C5.38 16.46 5 18.15 5 20c0 .55.45 1 1 1h1c.55 0 1-.3 1.2-.75l.8-1.75c.9.32 1.95.5 3 .5s2.1-.18 3-.5l.8 1.75c.2.45.65.75 1.2.75h1c.55 0 1-.45 1-1 0-1.85-.38-3.54-1.05-4.67A7.97 7.97 0 0020 10c0-4.42-3.58-8-8-8z" />
    <circle cx="9.5" cy="9.5" r="1" fill="currentColor" stroke="none" />
    <path d="M14 13c-1 1-3 1-4 0" />
    <path d="M15.5 7.5c.5-1 2-1.5 3-.5" />
    <path d="M8.5 7.5c-.5-1-2-1.5-3-.5" />
  </svg>
);

/** MySQL dolphin logo (simplified) */
export const MySQLIcon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <path d="M4.5 16c1-2 3-3 5.5-3s4.5 1 5.5 3" />
    <path d="M19 8c-1-3-4-5-7-5S5.5 5 5 8c-.3 1.5.5 3 2 4s3.5 1.5 5 1.5 3.5-.5 5-1.5 2.3-2.5 2-4z" />
    <path d="M16 6c1.5-.5 3.5 0 4 2s-.5 3.5-1.5 4" />
    <path d="M12 8v3" />
    <circle cx="9.5" cy="9" r="0.75" fill="currentColor" stroke="none" />
    <path d="M8 19l-2 3" />
    <path d="M16 19l2 3" />
    <path d="M12 19v3" />
  </svg>
);

/** Oracle arch/pillar logo (simplified) */
export const OracleIcon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <ellipse cx="12" cy="12" rx="9" ry="5" />
    <path d="M12 7v10" />
    <path d="M7.5 9v6" />
    <path d="M16.5 9v6" />
  </svg>
);

/** LibreDB database cylinder with L marker */
export const LibreDBIcon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <ellipse cx="12" cy="5" rx="7" ry="3" />
    <path d="M5 5v14c0 1.66 3.13 3 7 3s7-1.34 7-3V5" />
    <path d="M5 12c0 1.66 3.13 3 7 3s7-1.34 7-3" />
    <path d="M10 18.5h4" />
  </svg>
);

/**
 * Cassandra's eye, reduced to its outline.
 *
 * The project's own mark is an almond-shaped eye with a ringed pupil, and that is
 * what this draws: two arcs meeting at the corners, a circle for the iris and a
 * filled centre. No text, and no attempt at the gradient - a single-stroke mark at
 * weight 1.5 is what every other icon here is, and the eye reads at 14px.
 */
export const CassandraIcon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <path d="M2.5 12c2.6-3.7 5.8-5.5 9.5-5.5s6.9 1.8 9.5 5.5" />
    <path d="M2.5 12c2.6 3.7 5.8 5.5 9.5 5.5s6.9-1.8 9.5-5.5" />
    <circle cx="12" cy="12" r="3.4" />
    <circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" />
  </svg>
);

/**
 * DuckDB: an analytical store the app opens as a local file.
 *
 * Not a copy of the project's logo, which is a filled duck head in its own brand
 * yellow. This is the house idiom instead - one stroke at weight 1.5 - and what it
 * draws is the two halves of the id rather than the brand: a duck's head and bill
 * above a database cylinder, because the engine is a database FILE this process
 * opens and not a server it dials. The head is what tells it apart from every other
 * cylinder on the page. It still reads at 14px, where the eye is the only fill.
 */
export const DuckDBIcon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <circle cx="17.3" cy="6" r="3" />
    <polyline points="14.4 5 10.4 6 14.1 7.7" />
    <path d="M15.3 8.4 13.9 10.2" />
    <ellipse cx="9" cy="12" rx="5" ry="2" />
    <path d="M4 12v5.2c0 1.1 2.2 2 5 2s5-.9 5-2V12" />
    <circle cx="18.3" cy="5.2" r="0.85" fill="currentColor" stroke="none" />
  </svg>
);

/**
 * IBM Db2 LUW (#786): a database cylinder beside a "2", as strokes at the house weight with no fill,
 * which stays readable at the 14px the connection list draws.
 */
export const Db2Icon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <ellipse cx="8" cy="5.5" rx="5" ry="2.2" />
    <path d="M3 5.5v13c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2v-13" />
    <path d="M3 12c0 1.2 2.2 2.2 5 2.2s5-1 5-2.2" />
    <path d="M16.5 10.2c0-1 .8-1.7 1.8-1.7s1.8.7 1.8 1.7c0 1.7-3.6 2.9-3.6 5.1h3.7" />
  </svg>
);

/**
  </svg>
);

/**
 * Snowflake: a mark drawn for Studio, never the company's logo: a six-armed snowflake, three strokes through a centre
 * with a chevron on each arm. Stroked on the house 24-unit grid like the others.
 */
export const SnowflakeIcon: React.FC<IconProps> = ({ className, ...props }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    {...props}
  >
    <path d="M12 2.5 V21.5" />
    <path d="M3.77 7.25 L20.23 16.75" />
    <path d="M3.77 16.75 L20.23 7.25" />
    <path d="M13.94 3.56 L12 5.5 L10.06 3.56" />
    <path d="M5.66 6.09 L6.37 8.75 L3.71 9.46" />
    <path d="M3.71 14.54 L6.37 15.25 L5.66 17.91" />
    <path d="M10.06 20.44 L12 18.5 L13.94 20.44" />
    <path d="M18.34 17.91 L17.63 15.25 L20.29 14.54" />
    <path d="M20.29 9.46 L17.63 8.75 L18.34 6.09" />
  </svg>
);
