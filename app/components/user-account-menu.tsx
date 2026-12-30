import { Form, Link } from 'react-router';
import { LogOut, Settings, User } from 'lucide-react';
import { Avatar, AvatarFallback } from '#app/components/ui/avatar';
import { Button } from '#app/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#app/components/ui/dropdown-menu';

interface UserAccountMenuProps {
  user: {
    name: string;
    email?: string;
  };
}

export function UserAccountMenu({ user }: UserAccountMenuProps) {
  const initial = (user.name.trim().charAt(0) || '?').toUpperCase();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="flex items-center gap-2" aria-label="Account menu">
          <Avatar className="h-7 w-7">
            <AvatarFallback className="text-sm">{initial}</AvatarFallback>
          </Avatar>
          <span className="hidden sm:inline text-sm">{user.name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="font-normal">
          <div className="flex flex-col space-y-0.5">
            <span className="text-sm font-medium">{user.name}</span>
            {user.email && (
              <span className="truncate text-xs text-muted-foreground">{user.email}</span>
            )}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/profile" className="flex items-center cursor-pointer">
            <User className="mr-2 h-4 w-4" />
            Profile
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/dashboard" className="flex items-center cursor-pointer">
            <Settings className="mr-2 h-4 w-4" />
            Dashboard
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="p-0">
          <Form action="/logout" method="post" className="w-full">
            <button
              type="submit"
              className="flex items-center w-full px-2 py-1.5 text-sm cursor-pointer"
            >
              <LogOut className="mr-2 h-4 w-4" />
              Logout
            </button>
          </Form>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
