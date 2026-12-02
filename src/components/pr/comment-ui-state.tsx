import { createContext, useCallback, useContext, useState, type ReactNode, type SetStateAction } from "react";

const CommentUiStateContext = createContext<Map<string, unknown> | null>(null);

/**
 * Keeps comment-card UI state (open replies, edits, collapsed cards) outside the cards, so it
 * survives the diff virtualizer unmounting rows that scroll away and switching files.
 */
export function CommentUiStateProvider({ children }: { children: ReactNode }) {
    const [store] = useState(() => new Map<string, unknown>());
    return <CommentUiStateContext.Provider value={store}>{children}</CommentUiStateContext.Provider>;
}

/** `useState` remembered under `key` by the nearest provider; plain state without key or provider. */
export function useCommentUiState<T>(key: string | null, initial: T) {
    const store = useContext(CommentUiStateContext);
    const [value, setValue] = useState<T>(() => (key !== null && store?.has(key) ? (store.get(key) as T) : initial));
    const set = useCallback(
        (next: SetStateAction<T>) => {
            setValue((previous) => {
                const resolved = typeof next === "function" ? (next as (value: T) => T)(previous) : next;
                if (key !== null) {
                    store?.set(key, resolved);
                }
                return resolved;
            });
        },
        [key, store],
    );
    return [value, set] as const;
}
