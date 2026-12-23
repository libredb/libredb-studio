#!/usr/bin/env bun
/**
 * Writes the database of 500 tables that the agent's models are measured on (#3893), as SQL for PostgreSQL on stdout.
 *
 * Usage, on an empty database, as its owner:
 *   bun tests/fixtures/agent/model-protocol/app-500.ts | psql -X -q -v ON_ERROR_STOP=1 --single-transaction <database>
 * Then give the role that Studio connects with SELECT and nothing else. The script holds no role and no password.
 *
 * `COMPANY_TABLES` hold the rows: a company with departments, people and salaries, beside tables that look like the
 * right ones and are not. Every other table is empty and comes from GitLab's public schema, reduced to names, types and
 * keys in `../schema-ranking/gitlab.txt`; `NOTICE.txt` beside that file holds the source and its licence.
 * The rows come from a fixed seed, so the right answers in `key.json` stay right.
 *
 * What makes one reading of "Which part of the company costs us the most in salary?" the right one:
 * - `employee_salaries` holds one row for each person, the salary now or the last one before the person left.
 *   Somebody who left has `employees.left_on` and `employee_salaries.valid_to`, and costs nothing now.
 * - Earlier salaries stand in `salary_history` only. `department_budgets` and `headcount_plans` are plans,
 *   `payroll_runs` holds one sum for the whole company, and `cost_centers` and `contractors` hold no salary.
 * - Nothing but the department divides the people into parts: no person has an office, a cost center or a job title.
 * The department with the highest sum is neither the largest one, nor the one with the highest average, nor the first
 * when the people who left are counted, so each of these mistakes shows in the rows.
 * The three departments with more than 100 people are not the three with the highest sums, so a further question for
 * them is not answered by the head of the first list.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const GITLAB = path.resolve(import.meta.dir, "../schema-ranking/gitlab.txt");
const TABLES = 500;

/** Tables about people, members and costs that the 500 always hold, so that the right ones have to be found. */
const LOOK_ALIKES = [
  "ci_cost_settings",
  "issues",
  "member_roles",
  "members",
  "namespaces",
  "organization_users",
  "organizations",
  "projects",
  "user_group_member_roles",
  "users",
  "workforce_people",
  "workforce_unit_memberships",
];

/** The tables with rows, in an order in which each refers only to earlier ones. */
export const COMPANY_TABLES: Readonly<Record<string, string>> = {
  departments: "id bigint PRIMARY KEY, code text NOT NULL, name text NOT NULL, opened_on date NOT NULL, closed_on date",
  employees:
    "id bigint PRIMARY KEY, first_name text NOT NULL, last_name text NOT NULL, email text NOT NULL, department_id bigint NOT NULL REFERENCES departments (id), hired_on date NOT NULL, left_on date",
  employee_salaries:
    "id bigint PRIMARY KEY, employee_id bigint NOT NULL REFERENCES employees (id), annual_salary integer NOT NULL, valid_from date NOT NULL, valid_to date",
  salary_history:
    "id bigint PRIMARY KEY, employee_id bigint NOT NULL REFERENCES employees (id), annual_salary integer NOT NULL, valid_from date NOT NULL, replaced_on date NOT NULL",
  department_budgets:
    "id bigint PRIMARY KEY, department_id bigint NOT NULL REFERENCES departments (id), fiscal_year integer NOT NULL, planned_salaries integer NOT NULL, planned_travel integer NOT NULL",
  headcount_plans:
    "id bigint PRIMARY KEY, department_id bigint NOT NULL REFERENCES departments (id), fiscal_year integer NOT NULL, planned_people integer NOT NULL",
  payroll_runs:
    "id bigint PRIMARY KEY, period_start date NOT NULL, period_end date NOT NULL, people_paid integer NOT NULL, gross_total integer NOT NULL, status text NOT NULL",
  cost_centers: "id bigint PRIMARY KEY, code text NOT NULL, name text NOT NULL, annual_budget integer NOT NULL",
  contractors:
    "id bigint PRIMARY KEY, company_name text NOT NULL, cost_center_id bigint NOT NULL REFERENCES cost_centers (id), day_rate integer NOT NULL, contract_end date NOT NULL",
  job_titles: "id bigint PRIMARY KEY, title text NOT NULL, salary_from integer NOT NULL, salary_to integer NOT NULL",
  job_openings:
    "id bigint PRIMARY KEY, department_id bigint NOT NULL REFERENCES departments (id), job_title_id bigint NOT NULL REFERENCES job_titles (id), opened_on date NOT NULL, status text NOT NULL",
  job_candidates:
    "id bigint PRIMARY KEY, job_opening_id bigint NOT NULL REFERENCES job_openings (id), full_name text NOT NULL, expected_salary integer NOT NULL, applied_on date NOT NULL",
};

type Cell = string | number | null;
type Row = readonly Cell[];

/** Name, people now, people who left, lowest salary, highest salary, planned salaries and planned people for 2026. */
const DEPARTMENTS: readonly (readonly [string, number, number, number, number, number, number])[] = [
  ["Engineering", 156, 12, 58_000, 99_000, 12_600_000, 165],
  ["Field Service", 214, 25, 33_000, 49_000, 13_400_000, 230],
  ["Sales", 121, 18, 42_000, 76_000, 7_900_000, 125],
  ["Logistics", 96, 31, 31_000, 46_000, 5_200_000, 140],
  ["Customer Support", 88, 270, 32_000, 45_000, 4_100_000, 95],
  ["IT", 92, 6, 76_000, 104_000, 8_600_000, 95],
  ["Marketing", 45, 9, 42_000, 72_000, 2_700_000, 44],
  ["Finance", 37, 4, 50_000, 88_000, 2_600_000, 38],
  ["Quality", 31, 3, 41_000, 63_000, 1_700_000, 33],
  ["Human Resources", 22, 5, 42_000, 69_000, 1_300_000, 22],
  ["Procurement", 19, 2, 43_000, 70_000, 1_100_000, 20],
  ["Legal", 14, 1, 84_000, 118_000, 1_500_000, 15],
];

const FIRST_NAMES =
  "Ada Bruno Chloe Deniz Elif Farid Greta Hugo Ines Jonas Kaya Lena Mert Nora Omar Petra Quinn Rosa Selim Tara".split(
    " ",
  );
const LAST_NAMES =
  "Aydin Berg Costa Demir Evans Fischer Garcia Haas Ito Jansen Kaplan Lund Meyer Novak Okafor Polat Rossi Silva Toft Vogel".split(
    " ",
  );

/** mulberry32 with a fixed seed: the same rows on every machine. */
function generator(seed: number): (from: number, to: number) => number {
  let state = seed;
  return (from, to) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return from + Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * (to - from + 1));
  };
}

const two = (value: number): string => String(value).padStart(2, "0");

/** The rows of the company, by table. */
function companyRows(): Readonly<Record<string, readonly Row[]>> {
  const between = generator(3893);
  const day = (firstYear: number, lastYear: number): string =>
    `${between(firstYear, lastYear)}-${two(between(1, 12))}-${two(between(1, 28))}`;
  const salary = (low: number, high: number): number => between(low / 100, high / 100) * 100;

  const departments = DEPARTMENTS.map(([name], index): Row => [
    index + 1,
    `D${two(index + 1)}`,
    name,
    "2009-01-01",
    null,
  ]);

  // Hired in an order that mixes the departments, as the ids of a real company are.
  const places = DEPARTMENTS.flatMap(([, now, left], index) =>
    Array.from({ length: now + left }, (_, place) => ({ department: index, left: place >= now, key: between(0, 1e9) })),
  ).sort((a, b) => a.key - b.key);

  const employees: Row[] = [];
  const salaries: Row[] = [];
  const history: Row[] = [];
  places.forEach(({ department, left }, index) => {
    const id = index + 1;
    const [, , , low, high] = DEPARTMENTS[department];
    const first = FIRST_NAMES[between(0, FIRST_NAMES.length - 1)];
    const last = LAST_NAMES[between(0, LAST_NAMES.length - 1)];
    const hired = day(2010, 2019);
    const raised = day(2020, 2022);
    const leftOn = left ? day(2023, 2025) : null;
    const now = salary(low, high);
    employees.push([
      id,
      first,
      last,
      `${first}.${last}.${id}@example.com`.toLowerCase(),
      department + 1,
      hired,
      leftOn,
    ]);
    salaries.push([id, id, now, raised, leftOn]);
    history.push([id, id, Math.round((now * between(78, 95)) / 10_000) * 100, hired, raised]);
  });

  const titles: Row[] = ["Technician", "Engineer", "Account Manager", "Analyst", "Clerk", "Counsel"].map(
    (title, index) => [index + 1, title, 32_000 + index * 9_000, 52_000 + index * 13_000],
  );
  const openings: Row[] = Array.from({ length: 40 }, (_, index) => [
    index + 1,
    between(1, DEPARTMENTS.length),
    between(1, titles.length),
    day(2025, 2025),
    index % 3 === 0 ? "filled" : "open",
  ]);

  return {
    departments,
    employees,
    employee_salaries: salaries,
    salary_history: history,
    department_budgets: DEPARTMENTS.flatMap(([, , , , , planned], index) =>
      [2025, 2026].map((year, offset): Row => [
        index * 2 + offset + 1,
        index + 1,
        year,
        year === 2026 ? planned : Math.round(planned * 0.95),
        between(20, 200) * 1_000,
      ]),
    ),
    headcount_plans: DEPARTMENTS.map(([, , , , , , people], index) => [index + 1, index + 1, 2026, people]),
    payroll_runs: Array.from({ length: 12 }, (_, month) => [
      month + 1,
      `2025-${two(month + 1)}-01`,
      `2025-${two(month + 1)}-28`,
      between(930, 970),
      between(4_500, 4_800) * 1_000,
      "paid",
    ]),
    cost_centers: ["Head Office", "Plant South", "Plant North", "Vehicle Fleet", "Research Fund", "Training"].map(
      (name, index) => [index + 1, `C${two(index + 1)}`, name, between(8, 160) * 100_000],
    ),
    contractors: Array.from({ length: 60 }, (_, index) => [
      index + 1,
      `${LAST_NAMES[between(0, LAST_NAMES.length - 1)]} Services ${index + 1}`,
      between(1, 6),
      between(30, 120) * 10,
      day(2026, 2027),
    ]),
    job_titles: titles,
    job_openings: openings,
    job_candidates: Array.from({ length: 200 }, (_, index) => [
      index + 1,
      between(1, openings.length),
      `${FIRST_NAMES[between(0, FIRST_NAMES.length - 1)]} ${LAST_NAMES[between(0, LAST_NAMES.length - 1)]}`,
      salary(32_000, 110_000),
      day(2025, 2025),
    ]),
  };
}

const literal = (cell: Cell): string => (typeof cell === "string" ? `'${cell.replaceAll("'", "''")}'` : String(cell));

/** The company's tables and rows. SQLite reads this text too, which is how the key is tested without a server. */
export function companySql(): string {
  const rows = companyRows();
  return Object.entries(COMPANY_TABLES)
    .map(([table, columns]) => {
      const values = rows[table].map((row) => `(${row.map(literal).join(", ")})`).join(",\n");
      return `CREATE TABLE ${table} (${columns});\nINSERT INTO ${table} VALUES\n${values};\n`;
    })
    .join("\n");
}

interface GitlabTable {
  readonly name: string;
  readonly columns: readonly {
    readonly name: string;
    readonly type: string;
    readonly key: boolean;
    readonly target?: string;
  }[];
}

function readGitlabTables(): GitlabTable[] {
  return readFileSync(GITLAB, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [name, ...fields] = line.split("\t");
      const columns = fields.map((field) => {
        const [described, target] = field.split(" > ");
        const key = described.endsWith(" pk");
        const words = (key ? described.slice(0, -" pk".length) : described).split(" ");
        return { name: words[0], type: words.slice(1).join(" "), key, target };
      });
      return { name, columns };
    });
}

/** The look-alikes and, spread evenly over the alphabet, as many others as make the 500. */
function chosenGitlabTables(): GitlabTable[] {
  const all = readGitlabTables();
  const others = all.filter(({ name }) => !LOOK_ALIKES.includes(name));
  const wanted = TABLES - Object.keys(COMPANY_TABLES).length - LOOK_ALIKES.length;
  const spread = new Set(
    Array.from({ length: wanted }, (_, index) => others[Math.floor((index * others.length) / wanted)].name),
  );
  return all.filter(({ name }) => LOOK_ALIKES.includes(name) || spread.has(name));
}

/** The empty tables, with the foreign keys whose two ends are both among them. */
function gitlabSql(): string {
  const tables = chosenGitlabTables();
  const primaryKeys = new Map(
    tables.map(({ name, columns }) => [name, columns.filter(({ key }) => key).map((column) => column.name)]),
  );
  const create = tables.map(({ name, columns }) => {
    const lines = columns.map((column) => `"${column.name}" ${column.type}`);
    const primaryKey = primaryKeys.get(name) ?? [];
    if (primaryKey.length > 0) lines.push(`PRIMARY KEY (${primaryKey.map((column) => `"${column}"`).join(", ")})`);
    return `CREATE TABLE "${name}" (${lines.join(", ")});`;
  });
  const references = tables.flatMap(({ name, columns }) =>
    columns.flatMap((column) => {
      if (column.target === undefined) return [];
      const [table, key] = column.target.split(".");
      // PostgreSQL refers only to a unique column, and of a key with two columns neither is one.
      if (primaryKeys.get(table)?.join() !== key) return [];
      return [`ALTER TABLE "${name}" ADD FOREIGN KEY ("${column.name}") REFERENCES "${table}" ("${key}");`];
    }),
  );
  return [...create, ...references, ""].join("\n");
}

/** The whole database. */
export function schemaSql(): string {
  return `${companySql()}\n${gitlabSql()}\nANALYZE;\n`;
}

if (import.meta.main) process.stdout.write(schemaSql());
