export function verifyRole(...allowedRoles) {
  return (req, res, next) => {
    const role = req.user?.role;
    if (!role || !allowedRoles.includes(role)) {
      return res.status(403).json({ message: "Forbidden: insufficient role permissions" });
    }
    next();
  };
}

export const verifyAdmin = verifyRole("admin");
export const verifyOwner = verifyRole("owner");
export const verifyRenter = verifyRole("customer");
export const verifyCustomer = verifyRole("customer");
