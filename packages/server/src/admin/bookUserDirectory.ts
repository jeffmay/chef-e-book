import type { BookUserDirectory } from "@recipe-book/admin";
import type { AuthServices } from "../auth/services.ts";
import type { BookService } from "../books/bookService.ts";

/** The console's view of book users, over this server's own stores. */
export function createBookUserDirectory(auth: AuthServices, books: BookService): BookUserDirectory {
  return {
    account: (id) => auth.users.loadAccount(id),
    books: (id) => books.booksOf(id),
    async pendingDevices(id) {
      const account = await auth.users.loadAccount(id);
      const onAccount = new Set(account?.devices.map((device) => device.device_id));
      return (await auth.device_requests.readable(id))
        .filter((waiting) => !onAccount.has(waiting.payload.device.device_id))
        .map((waiting) => ({
          device: waiting.payload.device,
          requested_at: waiting.payload.requested_at,
        }));
    },
    declinePendingDevice: (id, deviceId) => auth.device_requests.remove(id, deviceId),
    orphanedBooks: (id) => books.orphanedBooks(id),
    async remove(id) {
      // Books first: a user whose account is gone can no longer be named a member of anything
      const deleted = await books.removeUser(id);
      await auth.device_requests.clear(id);
      await auth.users.remove(id);
      return deleted;
    },
  };
}
