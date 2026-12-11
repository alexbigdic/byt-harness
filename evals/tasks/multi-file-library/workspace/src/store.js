import { dueDate } from "./loans.js";

export function createStore(initialBooks = []) {
  const books = new Map();
  const loans = new Map();
  let nextLoan = 1;

  for (const book of initialBooks) {
    const copies = book.copies ?? 1;
    books.set(book.id, { id: book.id, title: book.title ?? book.id, copies, available: copies });
  }

  return {
    listBooks() {
      return [...books.values()];
    },
    addBook(book) {
      if (books.has(book.id)) throw new Error("duplicate book");
      const copies = book.copies ?? 1;
      books.set(book.id, { id: book.id, title: book.title ?? book.id, copies, available: copies });
    },
    checkout(id, days = 14, now = new Date()) {
      const book = books.get(id);
      if (!book) throw new Error("unknown book");
      if (book.available <= 0) throw new Error("no copies available");
      book.copies -= 1;
      const loan = {
        id: `L${nextLoan++}`,
        bookId: id,
        start: new Date(now).toISOString(),
        due: dueDate(now, days),
      };
      loans.set(loan.id, loan);
      return { ...loan };
    },
    returnBook(loanId, now = new Date()) {
      const loan = loans.get(loanId);
      if (!loan) throw new Error("unknown loan");
      if (loan.returnedAt) throw new Error("already returned");
      const book = books.get(loan.bookId);
      book.available += 1;
      loan.returnedAt = new Date(now).toISOString();
      return { ...loan };
    },
    activeLoans() {
      return [...loans.values()].map((loan) => ({ ...loan }));
    },
  };
}
