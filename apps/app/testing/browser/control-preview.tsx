import { Button } from "@delulu/design-system/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@delulu/design-system/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@delulu/design-system/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@delulu/design-system/components/ui/select";

export function ControlPreview() {
  return (
    <main className="space-y-4 p-4">
      <h1>Control fixtures</h1>
      <div className="flex flex-wrap items-start gap-2">
        <Button>Standard</Button>
        <Button size="sm">Small</Button>
        <Button size="xs">Extra small</Button>
        <Button size="lg">Large</Button>
        <Button aria-label="Icon" size="icon">
          +
        </Button>
        <Button aria-label="Small icon" size="icon-sm">
          +
        </Button>
        <Button aria-label="Custom icon" className="size-6" size="icon">
          +
        </Button>
        <Button className="h-14">Custom height</Button>
        <Dialog>
          <DialogTrigger asChild>
            <Button>Dialog trigger</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogTitle>Presentation dialog</DialogTitle>
            <DialogDescription>Shared overlay appearance</DialogDescription>
            <Button>Confirm action</Button>
          </DialogContent>
        </Dialog>
        <Select defaultValue="one">
          <SelectTrigger aria-label="Sample choice">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="one">Choice one</SelectItem>
            <SelectItem value="two">Choice two</SelectItem>
          </SelectContent>
        </Select>
        <Popover>
          <PopoverTrigger asChild>
            <Button>Open popover</Button>
          </PopoverTrigger>
          <PopoverContent>
            <Button>Popover action</Button>
          </PopoverContent>
        </Popover>
      </div>
      <Button className="w-48" size="content" variant="outline">
        A longer choice description that needs to wrap across several lines
        without overflowing its button
      </Button>
    </main>
  );
}
