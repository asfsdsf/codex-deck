import { PetCompanion, PetPicker } from "../../web/components/pet-companion";
import { partsClient } from "../parts";

export default partsClient({
  "app.pet": PetCompanion,
  "dialog.pets": PetPicker,
});
