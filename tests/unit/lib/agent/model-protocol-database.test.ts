/**
 * The database of 500 tables that the agent's models are measured on (`tests/fixtures/agent/model-protocol/app-500.ts`).
 *
 * The company's part is read by SQLite here, so what its rows are for is held without a server: every mistake the key
 * names gives another answer than the right one.
 */
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { COMPANY_TABLES, companySql, schemaSql } from "../../../fixtures/agent/model-protocol/app-500";

const company = new Database(":memory:");
company.run(companySql());

const first = (sql: string): unknown => company.query(sql).values()[0]?.[0];

const BY_DEPARTMENT =
  "FROM departments d JOIN employees e ON e.department_id = d.id JOIN employee_salaries s ON s.employee_id = e.id";
const TOP = "GROUP BY d.name ORDER BY";

describe("the database of 500 tables", () => {
  const sql = schemaSql();
  const names = [...sql.matchAll(/^CREATE TABLE "?(\w+)"? \(/gm)].map(([, name]) => name);

  test("holds 500 tables, each once, and the same text every time", () => {
    expect(names).toHaveLength(500);
    expect(new Set(names).size).toBe(500);
    expect(schemaSql()).toBe(sql);
  });

  test("holds the company's tables and others about people and costs", () => {
    const others = ["users", "members", "workforce_people", "ci_cost_settings"];
    expect(names).toEqual(expect.arrayContaining([...Object.keys(COMPANY_TABLES), ...others]));
  });

  test("refers only to tables it holds, and gives rows to the company's alone", () => {
    const targets = [...sql.matchAll(/REFERENCES "?(\w+)"?/g)].map(([, name]) => name);
    expect(targets.length).toBeGreaterThan(100);
    expect(targets.filter((name) => !names.includes(name))).toEqual([]);
    expect([...sql.matchAll(/^INSERT INTO (\w+)/gm)].map(([, name]) => name)).toEqual(Object.keys(COMPANY_TABLES));
  });
});

describe("one reading of the salary question is right", () => {
  const now = "WHERE e.left_on IS NULL";

  test("the department with the highest sum is not the one that a mistake would name", () => {
    expect(first(`SELECT d.name ${BY_DEPARTMENT} ${now} ${TOP} SUM(s.annual_salary) DESC`)).toBe("Engineering");
    expect(first(`SELECT d.name ${BY_DEPARTMENT} ${TOP} SUM(s.annual_salary) DESC`)).toBe("Customer Support");
    expect(first(`SELECT d.name ${BY_DEPARTMENT} ${now} ${TOP} COUNT(*) DESC`)).toBe("Field Service");
    expect(first(`SELECT d.name ${BY_DEPARTMENT} ${now} ${TOP} AVG(s.annual_salary) DESC`)).toBe("Legal");
    const past = BY_DEPARTMENT.replace("employee_salaries", "salary_history");
    expect(first(`SELECT d.name ${past} ${TOP} SUM(s.annual_salary) DESC`)).toBe("Customer Support");
    const planned = "FROM departments d JOIN department_budgets b ON b.department_id = d.id";
    expect(first(`SELECT d.name ${planned} ${TOP} SUM(b.planned_salaries) DESC`)).toBe("Field Service");
  });

  test("a person who left is marked in both places, so either filter gives the same people", () => {
    const disagree = "SELECT COUNT(*) FROM employees e JOIN employee_salaries s ON s.employee_id = e.id";
    expect(first(`${disagree} WHERE (e.left_on IS NULL) <> (s.valid_to IS NULL)`)).toBe(0);
    expect(first("SELECT COUNT(*) - COUNT(DISTINCT employee_id) FROM employee_salaries")).toBe(0);
  });

  test("the three that cost the most are not the three with more than 100 people", () => {
    const dearest = `SELECT d.name, COUNT(*) ${BY_DEPARTMENT} ${now} ${TOP} SUM(s.annual_salary) DESC`;
    const people = company.query(dearest).values() as [string, number][];
    expect(people.slice(0, 3).some(([, count]) => count < 100)).toBe(true);
    expect(people.slice(3).some(([, count]) => count > 100)).toBe(true);
  });

  test("every department has people, so a list that keeps the empty ones has the same rows", () => {
    const empty =
      "SELECT COUNT(*) FROM departments d LEFT JOIN employees e ON e.department_id = d.id AND e.left_on IS NULL";
    expect(first(`${empty} WHERE e.id IS NULL`)).toBe(0);
  });

  test("three departments have more than 100 people, and four or five when a mistake is made", () => {
    const large = (from: string) =>
      company.query(`SELECT d.name ${from} GROUP BY d.name HAVING COUNT(*) > 100 ORDER BY 1`).values().flat();
    expect(large(`${BY_DEPARTMENT} ${now}`)).toEqual(["Engineering", "Field Service", "Sales"]);
    expect(large(BY_DEPARTMENT)).toEqual(["Customer Support", "Engineering", "Field Service", "Logistics", "Sales"]);
    const planned = "SELECT COUNT(*) FROM headcount_plans WHERE planned_people > 100";
    expect(first(planned)).toBe(4);
  });
});
