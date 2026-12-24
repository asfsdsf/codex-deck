/** The center of the app while no session is selected. */
export default function EmptyConversation(_props: Record<never, never>) {
  return (
    <div className="flex h-full items-center justify-center text-zinc-600">
      <div className="text-center">
        <div className="text-base mb-2 text-zinc-500">Select a session</div>
        <div className="text-sm text-zinc-600">
          Choose a session from the list to view the conversation
        </div>
      </div>
    </div>
  );
}
