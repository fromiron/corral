import { type MeetingBotFace, petSheetPath } from '@corral/contracts';
import { BotFace, isPetFace, PetSprite } from '@corral/react/components';

export function AssistantPortrait({ face, size }: { face: MeetingBotFace; size: number }) {
  return (
    <span
      className="pet-greets grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      {isPetFace(face) ? (
        <PetSprite src={petSheetPath(face)} size={size} pose="idle" />
      ) : (
        <BotFace face={face} size={size} />
      )}
    </span>
  );
}
