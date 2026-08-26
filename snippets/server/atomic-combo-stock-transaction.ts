/**
 * Confirmación de pedidos con descuento de stock transaccional (ACID).
 * Descompone combos promocionales para verificar y restar el stock de cada ítem base,
 * haciendo rollback si algún componente no alcanza las existencias requeridas.
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

interface OrderItemPayload {
  id: string;
  type: 'BOOK' | 'ACCESSORY' | 'COMBO';
  title: string;
  quantity: number;
}

export class OrderConfirmationService {
  static async confirmOrder(orderId: string) {
    return prisma.$transaction(async (tx) => {
      const order = await tx.orderLead.findUnique({
        where: { id: orderId },
      });

      if (!order) {
        throw new Error('Pedido no encontrado');
      }

      if (order.status !== 'PENDING_WHATSAPP') {
        throw new Error('El pedido ya fue procesado anteriormente');
      }

      const items = order.items as unknown as OrderItemPayload[];

      if (!Array.isArray(items) || items.length === 0) {
        throw new Error('La orden no contiene ítems válidos');
      }

      for (const item of items) {
        if (item.type === 'BOOK') {
          const book = await tx.book.findUnique({ where: { id: item.id } });

          if (!book) {
            throw new Error(`El libro "${item.title}" ya no existe en el catálogo`);
          }

          if (book.stock < item.quantity) {
            throw new Error(
              `Stock insuficiente para "${book.title}". Disponible: ${book.stock}, requerido: ${item.quantity}`
            );
          }

          await tx.book.update({
            where: { id: item.id },
            data: { stock: { decrement: item.quantity } },
          });
        } else if (item.type === 'ACCESSORY') {
          const accessory = await tx.accessory.findUnique({ where: { id: item.id } });

          if (!accessory) {
            throw new Error(`El accesorio "${item.title}" ya no existe en el catálogo`);
          }

          if (accessory.stock < item.quantity) {
            throw new Error(
              `Stock insuficiente para "${accessory.title}". Disponible: ${accessory.stock}, requerido: ${item.quantity}`
            );
          }

          await tx.accessory.update({
            where: { id: item.id },
            data: { stock: { decrement: item.quantity } },
          });
        } else if (item.type === 'COMBO') {
          // Descomponer el combo en sus productos base para restar del inventario real
          const combo = await tx.combo.findUnique({
            where: { id: item.id },
            include: {
              books: true,
              accessories: true,
            },
          });

          if (!combo) {
            throw new Error(`El combo "${item.title}" ya no existe en el catálogo`);
          }

          for (const comboBook of combo.books) {
            const requiredQty = comboBook.quantity * item.quantity;
            const book = await tx.book.findUnique({ where: { id: comboBook.bookId } });

            if (!book) {
              throw new Error(`Libro del combo (${comboBook.bookId}) no encontrado`);
            }

            if (book.stock < requiredQty) {
              throw new Error(
                `Stock insuficiente para el libro "${book.title}" dentro del combo "${combo.title}". Disponible: ${book.stock}, requerido: ${requiredQty}`
              );
            }

            await tx.book.update({
              where: { id: comboBook.bookId },
              data: { stock: { decrement: requiredQty } },
            });
          }

          for (const comboAcc of combo.accessories) {
            const requiredQty = comboAcc.quantity * item.quantity;
            const acc = await tx.accessory.findUnique({ where: { id: comboAcc.accessoryId } });

            if (!acc) {
              throw new Error(`Accesorio del combo (${comboAcc.accessoryId}) no encontrado`);
            }

            if (acc.stock < requiredQty) {
              throw new Error(
                `Stock insuficiente para el accesorio "${acc.title}" dentro del combo "${combo.title}". Disponible: ${acc.stock}, requerido: ${requiredQty}`
              );
            }

            await tx.accessory.update({
              where: { id: comboAcc.accessoryId },
              data: { stock: { decrement: requiredQty } },
            });
          }
        }
      }

      return tx.orderLead.update({
        where: { id: orderId },
        data: { status: 'CONFIRMED' },
      });
    });
  }
}
