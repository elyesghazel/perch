import { createContext, useContext } from "react";

/** Settings save on their own; whoever keeps one calls this to say so. */
export const SavedContext = createContext<() => void>(() => {});
export const useSaved = () => useContext(SavedContext);
