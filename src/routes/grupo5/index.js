import { createGrupo5Router } from "../../grupo5/router.js";
import { requireAuth, requirePerm } from "../../middleware/auth.js";

export default createGrupo5Router({ requireAuth, requirePerm });
