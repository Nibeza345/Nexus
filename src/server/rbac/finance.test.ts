import { describe, expect, it } from "vitest";

import {
  canViewExpense,
  decideExpenseAction,
  expenseActions,
  EXPENSE_STATUSES,
  invoiceActions,
  INVOICE_STATUSES,
  isOutstanding,
  isOverdue,
  paymentStatus,
  type ExpenseAction,
  type ExpenseStatus,
} from "./finance";
import { ROLES, type Role } from "./roles";

describe("invoice payment status", () => {
  it("follows from what has been paid against the total", () => {
    expect(paymentStatus(0n, 10000n)).toBe("ISSUED");
    expect(paymentStatus(1n, 10000n)).toBe("PARTIALLY_PAID");
    expect(paymentStatus(9999n, 10000n)).toBe("PARTIALLY_PAID");
    expect(paymentStatus(10000n, 10000n)).toBe("PAID");
  });

  it("only issued and partially paid invoices are outstanding", () => {
    expect(INVOICE_STATUSES.filter(isOutstanding)).toEqual(["ISSUED", "PARTIALLY_PAID"]);
  });
});

describe("overdue", () => {
  it("is an outstanding invoice whose due date has passed; due today is not overdue", () => {
    expect(isOverdue("ISSUED", "2026-11-30", "2026-12-01")).toBe(true);
    expect(isOverdue("PARTIALLY_PAID", "2026-11-30", "2026-12-01")).toBe(true);
    expect(isOverdue("ISSUED", "2026-12-01", "2026-12-01")).toBe(false);
    expect(isOverdue("ISSUED", "2026-12-02", "2026-12-01")).toBe(false);
  });

  it("is never true for a draft, paid or void invoice, however old", () => {
    for (const status of ["DRAFT", "PAID", "VOID"] as const) expect(isOverdue(status, "2020-01-01", "2026-12-01")).toBe(false);
    expect(isOverdue("ISSUED", null, "2026-12-01")).toBe(false);
  });
});

describe("invoice lifecycle", () => {
  it("states exactly what each status allows", () => {
    expect(Object.fromEntries(INVOICE_STATUSES.map((status) => [status, invoiceActions(status)]))).toEqual({
      DRAFT: { edit: true, remove: true, issue: true, recordPayment: false, void: false },
      ISSUED: { edit: false, remove: false, issue: false, recordPayment: true, void: true },
      PARTIALLY_PAID: { edit: false, remove: false, issue: false, recordPayment: true, void: false },
      PAID: { edit: false, remove: false, issue: false, recordPayment: false, void: false },
      VOID: { edit: false, remove: false, issue: false, recordPayment: false, void: false },
    });
  });

  it("nothing but a draft can be edited or removed, and a void invoice allows nothing", () => {
    for (const status of INVOICE_STATUSES.filter((value) => value !== "DRAFT")) {
      expect(invoiceActions(status).edit || invoiceActions(status).remove, status).toBe(false);
    }
    expect(Object.values(invoiceActions("VOID")).some(Boolean)).toBe(false);
  });
});

describe("who may see an expense", () => {
  it("its submitter always; otherwise owners, admins and managers", () => {
    for (const role of ROLES) {
      expect(canViewExpense({ role, isSubmitter: true }), role).toBe(true);
      expect(canViewExpense({ role, isSubmitter: false }), role).toBe(role !== "EMPLOYEE");
    }
  });
});

describe("expense actions: the whole table", () => {
  const decide = (action: ExpenseAction, role: Role, isSubmitter: boolean, status: ExpenseStatus) => {
    const decision = decideExpenseAction(action, { role, isSubmitter }, status);
    return decision.allowed ? "ok" : decision.reason;
  };

  it("only the submitter edits, deletes, submits and reopens, in the right status", () => {
    const from: Record<string, ExpenseStatus> = { edit: "DRAFT", remove: "DRAFT", submit: "DRAFT", reopen: "REJECTED" };
    for (const action of ["edit", "remove", "submit", "reopen"] as const) {
      for (const role of ROLES) {
        for (const status of EXPENSE_STATUSES) {
          expect(decide(action, role, true, status), `${action} own ${role} ${status}`).toBe(status === from[action] ? "ok" : "expense_wrong_status");
          // Not even an owner edits or submits somebody else's expense.
          expect(decide(action, role, false, status), `${action} other ${role} ${status}`).toBe("insufficient_role");
        }
      }
    }
  });

  it("owners, admins and managers approve and reject other people's submitted expenses", () => {
    for (const action of ["approve", "reject"] as const) {
      for (const role of ROLES) {
        for (const status of EXPENSE_STATUSES) {
          const expected = role === "EMPLOYEE" ? "insufficient_role" : status === "SUBMITTED" ? "ok" : "expense_wrong_status";
          expect(decide(action, role, false, status), `${action} ${role} ${status}`).toBe(expected);
        }
      }
    }
  });

  it("nobody approves or rejects their own expense, whatever their role and whatever its status", () => {
    for (const action of ["approve", "reject"] as const) {
      for (const status of EXPENSE_STATUSES) {
        for (const role of ["OWNER", "ADMIN", "MANAGER"] as const) expect(decide(action, role, true, status), `${action} ${role} ${status}`).toBe("self_review");
        // An employee is refused on role first: they could not review anyone's.
        expect(decide(action, "EMPLOYEE", true, status)).toBe("insufficient_role");
      }
    }
  });

  it("only owners and admins mark an approved expense paid, their own included", () => {
    for (const role of ROLES) {
      for (const isSubmitter of [true, false]) {
        for (const status of EXPENSE_STATUSES) {
          const allowedRole = role === "OWNER" || role === "ADMIN";
          const expected = !allowedRole ? "insufficient_role" : status === "APPROVED" ? "ok" : "expense_wrong_status";
          expect(decide("pay", role, isSubmitter, status), `${role} ${isSubmitter} ${status}`).toBe(expected);
        }
      }
    }
  });

  it("a paid expense allows nothing to anyone", () => {
    for (const role of ROLES) {
      for (const isSubmitter of [true, false]) {
        expect(Object.values(expenseActions({ role, isSubmitter }, "PAID")).some(Boolean), `${role} ${isSubmitter}`).toBe(false);
      }
    }
  });

  it("an approved expense can no longer be edited, resubmitted or rejected", () => {
    expect(expenseActions({ role: "OWNER", isSubmitter: true }, "APPROVED")).toEqual({
      edit: false,
      remove: false,
      submit: false,
      reopen: false,
      approve: false,
      reject: false,
      pay: true,
    });
    expect(expenseActions({ role: "MANAGER", isSubmitter: false }, "APPROVED")).toMatchObject({ approve: false, reject: false, pay: false });
  });

  it("expenseActions agrees with decideExpenseAction for every combination", () => {
    for (const role of ROLES) {
      for (const isSubmitter of [true, false]) {
        for (const status of EXPENSE_STATUSES) {
          const actions = expenseActions({ role, isSubmitter }, status);
          for (const [action, allowed] of Object.entries(actions)) {
            expect(decideExpenseAction(action as ExpenseAction, { role, isSubmitter }, status).allowed).toBe(allowed);
          }
        }
      }
    }
  });
});
