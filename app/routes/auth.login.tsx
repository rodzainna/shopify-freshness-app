import { redirect, type LoaderFunctionArgs } from "react-router";

import { login } from "../shopify.server";

// Old login links; without this route auth.$ answers them with a 500
export const loader = async ({ request }: LoaderFunctionArgs) => {
  // Throws the install redirect when the link has ?shop=
  await login(request);

  return redirect("/");
};
